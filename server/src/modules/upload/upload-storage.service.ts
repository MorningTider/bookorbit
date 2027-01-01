import { Inject, Injectable, Logger, RequestTimeoutException, ServiceUnavailableException } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';
import { link, lstat, mkdir, open, opendir, rename, stat, unlink } from 'fs/promises';
import { createReadStream, createWriteStream } from 'fs';
import { dirname, join } from 'path';
import { Readable, Transform } from 'stream';
import { pipeline } from 'stream/promises';
import { randomUUID } from 'crypto';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';

import { storageConfig } from '../../config/config';
import { UPLOAD_SESSION_TTL_MS } from '../../common/constants/upload.constants';
import { uploadError } from './upload-errors';

export class UploadDestinationExistsError extends Error {}

/** How `linkToPath` placed a file: sharing the source's bytes, or as a copy of them. */
export type LinkedPlacement = 'linked' | 'copied';

/** Errors that mean this filesystem pair cannot hard link, so a copy is the way to place the file. */
const LINK_UNAVAILABLE_CODES = new Set(['EXDEV', 'EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EMLINK']);

@Injectable()
export class UploadStorageService {
  private readonly logger = new Logger(UploadStorageService.name);
  private readonly stagingDirectory: string;

  constructor(@Inject(storageConfig.KEY) storage: ConfigType<typeof storageConfig>) {
    this.stagingDirectory = join(storage.appDataPath, 'upload-staging');
  }

  // Resumable sessions live separately. Only unclaimed scratch files can remain here after a crash.
  @Interval(24 * 60 * 60 * 1000)
  async cleanupAbandonedUploads() {
    const startedAt = Date.now();
    let expired = 0;
    this.logger.log(`[upload.staging_cleanup] [start] ttlMs=${UPLOAD_SESSION_TTL_MS} - checking upload staging`);
    try {
      if (!(await lstat(this.stagingDirectory)).isDirectory()) {
        this.logger.warn(`[upload.staging_cleanup] [end] durationMs=${Date.now() - startedAt} skipped=true - upload staging is not a directory`);
        return;
      }
      const directory = await opendir(this.stagingDirectory);
      for await (const entry of directory) {
        if (!entry.isFile() || !/^bookorbit-upload-[a-f0-9-]{36}\.tmp$/.test(entry.name)) continue;
        const path = join(this.stagingDirectory, entry.name);
        const info = await lstat(path).catch((error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') return null;
          throw error;
        });
        if (!info?.isFile() || startedAt - info.mtimeMs < UPLOAD_SESSION_TTL_MS) continue;
        await this.cleanup(path);
        expired++;
      }
      this.logger.log(`[upload.staging_cleanup] [end] durationMs=${Date.now() - startedAt} expired=${expired} - expired upload staging checked`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        this.logger.log(`[upload.staging_cleanup] [end] durationMs=${Date.now() - startedAt} expired=${expired} - no upload staging directory`);
        return;
      }
      this.logger.warn(
        `[upload.staging_cleanup] [fail] durationMs=${Date.now() - startedAt} errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error))}" - upload staging cleanup failed`,
      );
    }
  }

  /**
   * Streams the multipart file to a temp path on disk. With `idleTimeoutMs`, a source that sends
   * nothing for that long is given up, so a connection gone half-open does not hold a request open
   * until the server restarts.
   */
  async streamToTemp(
    source: Readable,
    chunkLimitBytes?: number,
    options: { idleTimeoutMs?: number } = {},
  ): Promise<{ tempPath: string; sizeBytes: number }> {
    const tempPath = join(this.stagingDirectory, `bookorbit-upload-${randomUUID()}.tmp`);
    let stagingReady = false;
    let totalBytes = 0;
    let idleTimer: NodeJS.Timeout | undefined;
    const armIdleTimer = () => {
      if (!options.idleTimeoutMs) return;
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => source.destroy(new RequestTimeoutException('No upload data arrived in time')), options.idleTimeoutMs);
    };
    const limiter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        armIdleTimer();
        totalBytes += chunk.length;
        if (chunkLimitBytes !== undefined && totalBytes > chunkLimitBytes) {
          callback(uploadError.tooLarge('Chunk exceeds the allowed byte count'));
          return;
        }
        callback(null, chunk);
      },
    });

    try {
      await mkdir(this.stagingDirectory, { recursive: true, mode: 0o700 });
      if (!(await lstat(this.stagingDirectory)).isDirectory()) throw new ServiceUnavailableException('Upload staging directory is unavailable');
      stagingReady = true;
      armIdleTimer();
      await pipeline(source, limiter, createWriteStream(tempPath, { flags: 'wx', mode: 0o600 }));
    } catch (err) {
      if (stagingReady && (err as NodeJS.ErrnoException).code !== 'EEXIST') await this.cleanup(tempPath);
      if ((err as NodeJS.ErrnoException).code === 'ENOSPC') {
        throw uploadError.storageFull('The server does not have enough storage for this upload');
      }
      throw err;
    } finally {
      clearTimeout(idleTimer);
    }

    if ((source as Readable & { truncated?: boolean }).truncated) {
      await this.cleanup(tempPath);
      throw uploadError.tooLarge('The multipart stream was truncated');
    }

    const { size } = await stat(tempPath);
    return { tempPath, sizeBytes: size };
  }

  /**
   * Moves the temp file to an already-resolved absolute destination path.
   * Creates parent directories as needed.
   * Uses rename() and stages cross-device copies on the destination filesystem.
   */
  async moveToPath(tempPath: string, absolutePath: string): Promise<void> {
    await mkdir(dirname(absolutePath), { recursive: true });

    try {
      await rename(tempPath, absolutePath);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'EXDEV') {
        await this.copyAcrossDevices(tempPath, absolutePath);
      } else if (code === 'EEXIST') {
        throw new UploadDestinationExistsError('Upload destination already exists');
      } else if (code === 'ENOSPC') {
        throw uploadError.storageFull('The server does not have enough storage for this upload');
      } else {
        throw err;
      }
    }
  }

  /**
   * Places a file at an already-resolved destination and leaves the source where it is: a hard link
   * when the filesystem allows one, so a seeding torrent and the library share the same bytes, and
   * otherwise a copy staged on the destination filesystem, as the *arr apps do. Never replaces an
   * existing destination.
   */
  async linkToPath(sourcePath: string, absolutePath: string): Promise<LinkedPlacement> {
    await mkdir(dirname(absolutePath), { recursive: true });
    try {
      await link(sourcePath, absolutePath);
      return 'linked';
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'EEXIST') throw new UploadDestinationExistsError('Upload destination already exists');
      if (code === 'ENOSPC') throw uploadError.storageFull('The server does not have enough storage for this upload');
      if (!code || !LINK_UNAVAILABLE_CODES.has(code)) throw err;
    }
    await this.stageCopy(sourcePath, absolutePath);
    return 'copied';
  }

  private async copyAcrossDevices(sourcePath: string, destinationPath: string): Promise<void> {
    await this.stageCopy(sourcePath, destinationPath);
    await this.cleanup(sourcePath);
  }

  private async stageCopy(sourcePath: string, destinationPath: string): Promise<void> {
    const stagingPath = join(dirname(destinationPath), `.bookorbit-upload-${randomUUID()}.tmp`);
    const stagingFile = await open(stagingPath, 'wx');

    try {
      // copyFile also copies permissions, which ACL-backed shares may forbid despite allowing writes.
      // Stage without a book extension so scanners cannot ingest a partially written file.
      await pipeline(createReadStream(sourcePath), stagingFile.createWriteStream());
      await rename(stagingPath, destinationPath);
    } catch (err) {
      await stagingFile.close().catch(() => {});
      await this.cleanup(stagingPath);
      throw err;
    }
  }

  async cleanup(tempPath: string): Promise<void> {
    await unlink(tempPath).catch((err: NodeJS.ErrnoException) => {
      if (err.code !== 'ENOENT') {
        const errorClass = err.name ?? 'Error';
        const errorMessage = sanitizeLogValue(err.message);
        this.logger.warn(
          `[upload.storage_cleanup] [fail] path="${sanitizeLogValue(tempPath)}" errorClass=${errorClass} error="${errorMessage}" - file cleanup failed`,
        );
      }
    });
  }
}
