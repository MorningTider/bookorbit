import { execFile } from 'node:child_process';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { Inject, Injectable, Logger, ServiceUnavailableException, UnsupportedMediaTypeException, type OnModuleDestroy } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import type { AudiobookManifest, AudiobookManifestAsset } from '@bookorbit/types';

import type { RequestUser } from '../../common/types/request-user';
import { audioToolsConfig } from '../../config/config';
import { AudiobookService } from '../audiobook/audiobook.service';
import { absMediaConfig } from './abs-media.config';

const run = promisify(execFile);
const MAX_OUTPUT_BYTES = 256 * 1024 * 1024;
const MAX_CONCURRENT = 2;
const CACHE_TTL_MS = 180_000;
type Asset = Awaited<ReturnType<AudiobookService['getAsset']>>;
type Output = { directory: string; asset: Asset };

@Injectable()
export class AbsMediaService implements OnModuleDestroy {
  private readonly logger = new Logger(AbsMediaService.name);
  private readonly probes = new Map<string, number>();
  private activeProbes = 0;
  private encoding = 0;
  private readonly outputs = new Map<string, Promise<Output>>();

  constructor(
    @Inject(absMediaConfig.KEY) readonly options: ConfigType<typeof absMediaConfig>,
    @Inject(audioToolsConfig.KEY) private readonly tools: ConfigType<typeof audioToolsConfig>,
    private readonly audio: AudiobookService,
  ) {}

  async manifest(bookId: number, user: RequestUser) {
    const manifest = await this.audio.getManifest(bookId, user);
    if (manifest.assets.every((asset) => asset.durationMs)) return manifest;
    const assets = manifest.assets.map((asset) => ({ ...asset }));
    let budget = 8;
    for (const asset of assets) {
      if (asset.durationMs) continue;
      const known = this.probes.get(asset.etag);
      if (known) asset.durationMs = known;
      else if (budget-- > 0 && this.activeProbes < MAX_CONCURRENT) asset.durationMs = await this.probe(bookId, user, asset);
    }
    const totalDurationMs = assets.every((asset) => asset.durationMs)
      ? assets.reduce((total, asset) => total + asset.durationMs!, 0)
      : manifest.totalDurationMs;
    return { ...manifest, assets, totalDurationMs } satisfies AudiobookManifest;
  }

  private async probe(bookId: number, user: RequestUser, asset: AudiobookManifestAsset) {
    this.activeProbes++;
    try {
      const file = await this.audio.getAsset(bookId, asset.assetId, user);
      const { stdout } = await run(
        this.tools.ffprobePath,
        ['-v', 'error', '-protocol_whitelist', 'file', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file.path],
        { timeout: 3000, killSignal: 'SIGKILL', maxBuffer: 16_384 },
      );
      const duration = Math.round(Number(stdout) * 1000);
      if (!Number.isSafeInteger(duration) || duration <= 0) return null;
      if (this.probes.size >= 2048) this.probes.clear();
      this.probes.set(asset.etag, duration);
      return duration;
    } catch {
      return null;
    } finally {
      this.activeProbes--;
    }
  }

  async transcode(asset: Asset, user: RequestUser): Promise<Asset> {
    if (!this.options.transcodeEnabled) throw new UnsupportedMediaTypeException('Audio transcoding is disabled');
    const key = [user.id, asset.id, asset.size, asset.mtimeMs].join(':');
    const cached = this.outputs.get(key);
    if (cached) return (await cached).asset;
    if (this.encoding >= MAX_CONCURRENT || this.outputs.size >= 8) throw new ServiceUnavailableException('Audio encoder is busy');
    const job = this.encode(asset, user);
    this.outputs.set(key, job);
    try {
      const output = await job;
      setTimeout(() => {
        void this.expire(key);
      }, CACHE_TTL_MS).unref();
      return output.asset;
    } catch (error) {
      this.outputs.delete(key);
      throw error;
    }
  }

  private async encode(asset: Asset, user: RequestUser): Promise<Output> {
    const fields = `fileId=${asset.id} userId=${user.id}`;
    const started = Date.now();
    this.logger.log(`[abs.transcode] [start] ${fields} - encoding requested audio`);
    this.encoding++;
    let directory: string | undefined;
    try {
      directory = await mkdtemp(join(tmpdir(), 'bookorbit-abs-'));
      const path = join(directory, `${asset.id}.mp3`);
      await run(
        this.tools.ffmpegPath,
        [
          '-v',
          'error',
          '-nostdin',
          '-n',
          '-protocol_whitelist',
          'file',
          '-i',
          asset.path,
          '-map',
          '0:a:0',
          '-vn',
          '-map_metadata',
          '-1',
          '-map_chapters',
          '-1',
          '-threads',
          '1',
          '-c:a',
          'libmp3lame',
          '-b:a',
          '128k',
          '-fs',
          String(MAX_OUTPUT_BYTES),
          path,
        ],
        { timeout: 120_000, killSignal: 'SIGKILL', maxBuffer: 65_536 },
      );
      const { size, mtimeMs } = await stat(path);
      if (!size || size >= MAX_OUTPUT_BYTES) throw new UnsupportedMediaTypeException('Encoded audio exceeds the output limit');
      this.logger.log(`[abs.transcode] [end] ${fields} durationMs=${Date.now() - started} bytes=${size} - audio encoded`);
      return { directory, asset: { id: asset.id, path, format: 'mp3', size, mtimeMs } };
    } catch (error) {
      this.logger.warn(
        `[abs.transcode] [fail] ${fields} durationMs=${Date.now() - started} errorClass=${error instanceof Error ? error.name : 'UnknownError'} error="audio conversion failed" - original retained`,
      );
      if (directory) await this.cleanup(directory);
      if (error instanceof UnsupportedMediaTypeException) throw error;
      throw new ServiceUnavailableException('Audio conversion failed');
    } finally {
      this.encoding--;
    }
  }

  private async cleanup(directory: string) {
    await rm(directory, { recursive: true, force: true }).catch(() =>
      this.logger.warn('[abs.transcode] [fail] errorClass=CleanupFailed error="temporary audio cleanup failed" - could not remove output'),
    );
  }

  private async expire(key: string) {
    const job = this.outputs.get(key);
    this.outputs.delete(key);
    const output = await job?.catch(() => null);
    if (output) await this.cleanup(output.directory);
  }

  async onModuleDestroy() {
    await Promise.all([...this.outputs.keys()].map((key) => this.expire(key)));
  }
}
