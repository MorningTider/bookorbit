import { ConflictException, Inject, Injectable, Logger } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { CronExpression } from '@nestjs/schedule';
import { RECOVERY_DAYS, type RecoveryAction } from '@bookorbit/types';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, lstat, mkdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { SystemCron } from '../../common/decorators/system-cron.decorator';
import { fullFileSha256 } from '../../common/utils/full-file-sha256.utils';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { storageConfig } from '../../config/config';
import { PathPolicyService } from '../path/path-policy.service';
import { FileRecoveryRepository } from './file-recovery.repository';

@Injectable()
export class RecoveryArchiveService {
  private readonly dir: string;
  private readonly log = new Logger(RecoveryArchiveService.name);
  constructor(
    private readonly repo: FileRecoveryRepository,
    private readonly paths: PathPolicyService,
    @Inject(storageConfig.KEY) storage: ConfigType<typeof storageConfig>,
  ) {
    this.dir = join(storage.appDataPath, 'file-recovery');
  }
  path(id: string) {
    return join(this.dir, id);
  }
  async save(userId: number | null | undefined, action: RecoveryAction, paths: string[], toc?: { before: string; after: string }) {
    if (!userId || !paths.length || !(await this.repo.enabled(userId))) return;
    const started = Date.now();
    const context = `userId=${userId} action=${action} count=${paths.length}`;
    this.log.log(`[recovery.save] [start] ${context} - retaining library files`);
    let count = 0;
    try {
      await mkdir(this.dir, { recursive: true, mode: 0o700 });
      if (!(await lstat(this.dir)).isDirectory()) throw new ConflictException('Invalid recovery directory');
      const expiresAt = new Date(started + RECOVERY_DAYS * 86400000);
      for (let offset = 0; offset < paths.length; offset += 64) {
        const batch = [...new Set(paths.slice(offset, offset + 64))];
        const rows = await this.repo.targets(batch);
        if (rows.length !== batch.length) throw new ConflictException('File list changed before backup');
        for (const target of rows) {
          const src = await this.paths.assertWithinRoot(target.absolutePath, target.root);
          const stat = await lstat(src).catch((e: NodeJS.ErrnoException) => {
            if (e.code === 'ENOENT' && action === 'delete') return null;
            throw e;
          });
          if (!stat) continue;
          if (!stat.isFile()) throw new ConflictException('Recovery requires a regular file');
          const id = randomUUID();
          const dest = this.path(id);
          await copyFile(src, dest, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
          try {
            const sha256 = await fullFileSha256(dest);
            const current = await lstat(src);
            if (
              !current.isFile() ||
              current.ino !== stat.ino ||
              current.size !== stat.size ||
              current.mtimeMs !== stat.mtimeMs ||
              (toc && sha256 !== toc.before)
            )
              throw new ConflictException('File changed during backup');
            await this.repo.insert({ ...target, userId, id, expiresAt, action, sha256, afterSha256: toc?.after ?? null, size: stat.size });
            count++;
          } catch (error) {
            await unlink(dest);
            throw error;
          }
        }
      }
      this.log.log(`[recovery.save] [end] ${context} durationMs=${Date.now() - started} saved=${count} - files retained`);
    } catch (error) {
      this.log.error(
        `[recovery.save] [fail] ${context} durationMs=${Date.now() - started} errorClass=${error instanceof Error ? error.name : 'Unknown'} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error))}" - backup failed`,
      );
      throw new ConflictException('Could not retain the original files. Check storage and permissions before retrying.');
    }
  }
  private expiryCursor = 0;
  @SystemCron(CronExpression.EVERY_HOUR)
  async expire() {
    const now = new Date();
    let checked = 0,
      removed = 0;
    try {
      for (let batch = 0; batch < 20; batch++) {
        const rows = await this.repo.expired(now, this.expiryCursor);
        if (!rows.length) {
          this.expiryCursor = 0;
          break;
        }
        if (!checked) this.log.log('[recovery.expire] [start] - removing expired copies');
        checked += rows.length;
        const ids: string[] = [];
        for (const { id } of rows) {
          try {
            await unlink(this.path(id));
            ids.push(id);
          } catch (e) {
            if ((e as NodeJS.ErrnoException).code === 'ENOENT') ids.push(id);
            else
              this.log.warn(
                `[recovery.expire] [fail] id=${id} durationMs=${Date.now() - now.getTime()} errorClass=FilesystemError error="Could not remove expired copy" - retry next cycle`,
              );
          }
        }
        await this.repo.purge(ids, now);
        removed += ids.length;
        this.expiryCursor = rows[rows.length - 1].sequence;
      }
      if (checked)
        this.log.log(`[recovery.expire] [end] count=${checked} durationMs=${Date.now() - now.getTime()} removed=${removed} - removed expired copies`);
    } catch (error) {
      this.log.error(
        `[recovery.expire] [fail] count=${checked} durationMs=${Date.now() - now.getTime()} errorClass=${error instanceof Error ? error.name : 'Unknown'} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error))}" - recovery cleanup failed`,
      );
    }
  }
}
