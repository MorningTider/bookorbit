import { resolveSourceFolder } from './source-destination';
import { createReadStream } from 'node:fs';
import { GithubSourceService, githubJobIdentity } from './github-source.service';
import type { GithubSourceFile } from '@bookorbit/types';
import { DownloadSourcePolicy } from './download-source-policy.service';
import { ChapterRuleRegistry } from './chapter-rule-registry.service';
import { RuleChapterSource } from './rule-chapter-source';
import type { BookSourceStatus, BookSourceJobProgress, ImportResolution } from '@bookorbit/types';
import { BadRequestException, Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { bookSourceConfig } from '../../config/config';
import type { RequestUser } from '../../common/types/request-user';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { LibraryService } from '../library/library.service';
import { UploadService } from '../upload/upload.service';
import { UploadValidatorService } from '../upload/upload-validator.service';
import { TomatoRuntimeService } from './tomato-runtime.service';
import { ChapterDownloadService } from './chapter-download.service';
import { QidianChapterSource, qidianBookId } from './qidian-chapter-source';
import { tomatoBookId } from './tomato-protocol';

@Injectable()
export class BookSourceService {
  private readonly logger = new Logger(BookSourceService.name);
  constructor(
    private readonly downloadPolicy: DownloadSourcePolicy,
    @Inject(bookSourceConfig.KEY) private readonly config: ConfigType<typeof bookSourceConfig>,
    private readonly libraries: LibraryService,
    private readonly upload: UploadService,
    private readonly validator: UploadValidatorService,
    private readonly tomato: TomatoRuntimeService,
    private readonly chapters: ChapterDownloadService,
    private readonly qidian: QidianChapterSource,
    private readonly rules: ChapterRuleRegistry,
    @Optional() private readonly github?: GithubSourceService,
    @Optional() private readonly follows?: BookFollowService,
  ) {}

  async status(): Promise<BookSourceStatus> {
    return {
      ...(this.github ? { github: await this.github.status() } : {}),
      fanqie: { enabled: await this.downloadPolicy.enabled('fanqie'), configured: this.config.tomatoBinaryPath.length > 0, format: 'epub' as const },
      qidian: {
        enabled: await this.downloadPolicy.enabled('qidian'),
        configured: true,
        format: 'epub' as const,
        scope: 'public-free-volumes' as const,
      },
    };
  }

  async acquireGithub(
    libraryId: number,
    folderId: number | undefined,
    identity: string,
    user: RequestUser,
    signal: AbortSignal,
    beforeImport?: (title: string) => Promise<void>,
    onProgress?: (progress: BookSourceJobProgress) => void,
    importResolution?: ImportResolution,
    sourceFile?: GithubSourceFile,
  ) {
    if (!this.github || !sourceFile || githubJobIdentity(sourceFile) !== identity)
      throw new BadRequestException('GitHub task snapshot is missing or invalid');
    const file = sourceFile;
    await this.libraries.verifyAccessLevel(user, libraryId, 'editor');
    folderId = resolveSourceFolder(await this.libraries.findOne(libraryId), folderId);
    const library = await this.libraries.findOne(libraryId);
    this.validator.validateFormat(file.filename, library.allowedFormats);
    return this.github.withDownload(file, signal, onProgress, async (path) => {
      signal.throwIfAborted();
      await this.libraries.verifyAccessLevel(user, libraryId, 'editor');
      folderId = resolveSourceFolder(await this.libraries.findOne(libraryId), folderId);
      const destination = await this.libraries.findOne(libraryId);
      this.validator.validateFormat(file.filename, destination.allowedFormats);
      await beforeImport?.(file.title);
      return this.upload.upload(libraryId, folderId, this.validator.sanitizeFilename(file.filename), createReadStream(path), user, {
        ...(importResolution ? { resolution: importResolution } : {}),
        origin: { provider: 'github', id: identity.slice(7) },
      });
    });
  }

  async chapterSources() {
    return (await this.rules.all()).map(({ key, label }) => ({ key, label }));
  }

  async acquireRuleChapters(
    libraryId: number,
    folderId: number | undefined,
    identity: string,
    user: RequestUser,
    signal: AbortSignal,
    beforeImport?: (title: string) => Promise<void>,
    onProgress?: (progress: BookSourceJobProgress) => void,
    importResolution?: ImportResolution,
  ) {
    if (!/^[a-z][a-z0-9-]{0,6}:[a-zA-Z0-9][a-zA-Z0-9_-]{0,15}$/.test(identity)) throw new BadRequestException('书源任务标识无效');
    const [key, bookId] = identity.split(':');
    await this.libraries.verifyAccessLevel(user, libraryId, 'editor');
    folderId = resolveSourceFolder(await this.libraries.findOne(libraryId), folderId);
    const adapter = new RuleChapterSource(await this.rules.get(key!));
    return this.chapters.withDownload(adapter, bookId!, signal, onProgress, async (path, title) => {
      signal.throwIfAborted();
      await beforeImport?.(title);
      await this.libraries.verifyAccessLevel(user, libraryId, 'editor');
      folderId = resolveSourceFolder(await this.libraries.findOne(libraryId), folderId);
      return this.upload.upload(libraryId, folderId, this.validator.sanitizeFilename(`${title}.epub`), createReadStream(path), user, {
        ...(importResolution ? { resolution: importResolution } : {}),
        origin: { provider: adapter.key, id: bookId! },
      });
    });
  }

  async acquireQidian(
    libraryId: number,
    folderId: number | undefined,
    bookId: string,
    user: RequestUser,
    signal: AbortSignal,
    beforeImport?: (title: string) => Promise<void>,
    onProgress?: (progress: BookSourceJobProgress) => void,
    importResolution?: ImportResolution,
  ) {
    await this.downloadPolicy.assertEnabled('qidian');
    qidianBookId(bookId);
    await this.libraries.verifyAccessLevel(user, libraryId, 'editor');
    folderId = resolveSourceFolder(await this.libraries.findOne(libraryId), folderId);
    return this.chapters.withDownload(this.qidian, bookId, signal, onProgress, async (path, title) => {
      signal.throwIfAborted();
      await beforeImport?.(title);
      await this.libraries.verifyAccessLevel(user, libraryId, 'editor');
      folderId = resolveSourceFolder(await this.libraries.findOne(libraryId), folderId);
      return this.upload.upload(libraryId, folderId, this.validator.sanitizeFilename(`${title}.epub`), createReadStream(path), user, {
        ...(importResolution ? { resolution: importResolution } : {}),
        origin: { provider: 'qidian', id: bookId },
      });
    });
  }

  async acquireTomato(
    libraryId: number,
    folderId: number | undefined,
    bookId: string,
    user: RequestUser,
    signal: AbortSignal,
    beforeImport?: (title: string) => Promise<void>,
    onProgress?: (progress: BookSourceJobProgress) => void,
    importResolution?: ImportResolution,
    autoFollow = false,
  ) {
    await this.downloadPolicy.assertEnabled('fanqie');
    tomatoBookId(bookId);
    await this.libraries.verifyAccessLevel(user, libraryId, 'editor');
    folderId = resolveSourceFolder(await this.libraries.findOne(libraryId), folderId);
    const startedAt = Date.now();
    this.logger.log(`[book_source.acquire] [start] userId=${user.id} libraryId=${libraryId} bookId=${bookId} - acquisition started`);
    try {
      const result = await this.tomato.withDownload(bookId, signal, onProgress, async (path, title) => {
        signal.throwIfAborted();
        await beforeImport?.(title);
        await this.libraries.verifyAccessLevel(user, libraryId, 'editor');
        folderId = resolveSourceFolder(await this.libraries.findOne(libraryId), folderId);
        return this.upload.upload(libraryId, folderId, this.validator.sanitizeFilename(`${title}.epub`), createReadStream(path), user, {
          ...(importResolution ? { resolution: importResolution } : {}),
          origin: { provider: 'fanqie', id: bookId },
        });
      });
      const initialized = await this.initializeFollow(result.bookId, bookId, user, autoFollow);
      this.logger.log(
        `[book_source.acquire] [end] userId=${user.id} libraryId=${libraryId} bookId=${bookId} durationMs=${Date.now() - startedAt} importedBookId=${result.bookId} - acquisition imported`,
      );
      return autoFollow && !initialized ? { ...result, followFailed: true } : result;
    } catch (error) {
      this.logger.warn(
        `[book_source.acquire] [fail] userId=${user.id} libraryId=${libraryId} bookId=${bookId} durationMs=${Date.now() - startedAt} errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error))}" - acquisition failed`,
      );
      throw error;
    }
  }

  async initializeFollow(bookId: number, sourceBookId: string, user: RequestUser, autoFollow: boolean) {
    if (!this.follows) return false;
    const startedAt = Date.now();
    try {
      if (autoFollow) await this.follows.afterImport(bookId, sourceBookId, user, true);
      else await this.follows.afterImport(bookId, sourceBookId, user);
      return true;
    } catch (error) {
      this.logger.warn(
        `[book_follow.initialize] [fail] bookId=${bookId} userId=${user.id} durationMs=${Date.now() - startedAt} errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error))}" - book imported but initial catalogue check was not queued`,
      );
      return false;
    }
  }
}
import { BookFollowService } from './book-follow.service';
