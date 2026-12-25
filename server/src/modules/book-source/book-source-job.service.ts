import { resolveSourceFolder } from './source-destination';
import { Optional } from '@nestjs/common';
import { GithubSourceService, githubJobIdentity } from './github-source.service';
import { UploadValidatorService } from '../upload/upload-validator.service';
import { ImportReviewService } from '../import-review/import-review.service';
import { importResolutionFromDto } from '../import-review/dto/import-review.dto';
import type { ImportResolution } from '@bookorbit/types';
import { BookSourceProgress } from './book-source-progress.service';
import { DownloadSourcePolicy } from './download-source-policy.service';
import { BadRequestException } from '@nestjs/common';
import { ChapterRuleRegistry } from './chapter-rule-registry.service';
import { ForbiddenException, Inject, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import type { BookSourceJob, BookSourceJobPage, BookSourceJobStatus, BookSourceJobProgress } from '@bookorbit/types';
import { bookSourceConfig } from '../../config/config';
import { apiKeyCredentialOf, type RequestUser } from '../../common/types/request-user';
import { bookSourceJobs } from '../../db/schema';
import { LibraryService } from '../library/library.service';
import { BookSourceJobRepository } from './book-source-job.repository';
import { requireFollowPermission } from './book-follow.service';
import { qidianBookId } from './qidian-chapter-source';
import { tomatoBookId } from './tomato-protocol';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';

export function sourceJobResponse(job: typeof bookSourceJobs.$inferSelect, progress?: BookSourceJobProgress): BookSourceJob {
  return {
    id: job.id,
    ...(job.autoFollow ? { autoFollow: true } : {}),
    libraryId: job.libraryId,
    sourceBookId: job.sourceBookId.includes(':') ? job.sourceBookId.split(':')[1]! : job.sourceBookId,
    ...(job.sourceBookId.includes(':') ? { source: job.sourceBookId.split(':')[0]! } : {}),
    title: job.title || progress?.title || '',
    ...(progress ? { progress } : {}),
    status: job.status as BookSourceJobStatus,
    attempts: job.attempts,
    retryable: job.retryable,
    cancelRequested: job.cancelRequested,
    resultBookId: job.resultBookId,
    ...(job.reviewId ? { reviewId: job.reviewId } : {}),
    error: job.error?.startsWith('入库未确认') ? '文件下载完成，但入库未确认，请先核对书库。' : job.error,
    createdAt: job.createdAt.toISOString(),
    updatedAt: job.updatedAt.toISOString(),
  };
}

@Injectable()
export class BookSourceJobService {
  private readonly logger = new Logger(BookSourceJobService.name);
  constructor(
    private readonly progress: BookSourceProgress,
    private readonly importReviews: ImportReviewService,
    private readonly downloadPolicy: DownloadSourcePolicy,
    private readonly repository: BookSourceJobRepository,
    private readonly libraries: LibraryService,
    private readonly rules: ChapterRuleRegistry,
    private readonly validator: UploadValidatorService,
    @Inject(bookSourceConfig.KEY) private readonly config: ConfigType<typeof bookSourceConfig>,
    @Optional() private readonly github?: GithubSourceService,
  ) {}

  async enqueue(
    libraryId: number,
    folderId: number | undefined,
    bookId: string,
    user: RequestUser,
    resolution?: ImportResolution,
    autoFollow = false,
  ) {
    return this.mutate('book_source.enqueue', `userId=${user.id} libraryId=${libraryId}`, async () => {
      if (autoFollow) requireFollowPermission(user);
      await this.downloadPolicy.assertEnabled('fanqie');
      tomatoBookId(bookId);
      if (!this.config.tomatoBinaryPath) throw new ServiceUnavailableException('番茄下载器未配置');
      folderId = await this.verifyDestination(libraryId, user, 'book.epub', folderId);
      if (autoFollow) {
        const choice = resolution ? importResolutionFromDto(resolution) : undefined;
        return sourceJobResponse(await this.repository.enqueue(user.id, libraryId, folderId, bookId, choice, undefined, true));
      }
      return sourceJobResponse(
        await (resolution
          ? this.repository.enqueue(user.id, libraryId, folderId, bookId, importResolutionFromDto(resolution))
          : this.repository.enqueue(user.id, libraryId, folderId, bookId)),
      );
    });
  }

  async enqueueQidian(libraryId: number, folderId: number | undefined, bookId: string, user: RequestUser, resolution?: ImportResolution) {
    return this.mutate('book_source.enqueue', `userId=${user.id} libraryId=${libraryId}`, async () => {
      await this.downloadPolicy.assertEnabled('qidian');
      qidianBookId(bookId);
      folderId = await this.verifyDestination(libraryId, user, 'book.epub', folderId);
      return sourceJobResponse(
        await (resolution
          ? this.repository.enqueue(user.id, libraryId, folderId, `qidian:${bookId}`, importResolutionFromDto(resolution))
          : this.repository.enqueue(user.id, libraryId, folderId, `qidian:${bookId}`)),
      );
    });
  }

  async enqueueRule(libraryId: number, folderId: number | undefined, source: string, bookId: string, user: RequestUser) {
    return this.mutate('book_source.enqueue', `userId=${user.id} libraryId=${libraryId}`, async () => {
      if (!/^[a-z][a-z0-9-]{0,6}$/.test(source) || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,15}$/.test(bookId))
        throw new BadRequestException('书源或书籍编号无效');
      folderId = await this.verifyDestination(libraryId, user, 'book.epub', folderId);
      await this.rules.get(source);
      return sourceJobResponse(await this.repository.enqueue(user.id, libraryId, folderId, `${source}:${bookId}`));
    });
  }

  async enqueueGithub(
    libraryId: number,
    folderId: number | undefined,
    entryId: number,
    blobSha: string | null | undefined,
    user: RequestUser,
    resolution?: ImportResolution,
  ) {
    return this.mutate('book_source.enqueue', `userId=${user.id} libraryId=${libraryId}`, async () => {
      if (!this.github) throw new ServiceUnavailableException('GitHub source is unavailable');
      await this.libraries.verifyAccessLevel(user, libraryId, 'editor');
      const file = await this.github.prepare(entryId, blobSha);
      folderId = await this.verifyDestination(libraryId, user, file.filename, folderId);
      return sourceJobResponse(
        await this.repository.enqueue(
          user.id,
          libraryId,
          folderId,
          githubJobIdentity(file),
          resolution ? importResolutionFromDto(resolution) : undefined,
          file,
        ),
      );
    });
  }

  private async verifyDestination(libraryId: number, user: RequestUser, filename = 'book.epub', folderId?: number): Promise<number> {
    await this.libraries.verifyAccessLevel(user, libraryId, 'editor');
    const library = await this.libraries.findOne(libraryId);
    this.validator.validateFormat(filename, library.allowedFormats);
    return resolveSourceFolder(library, folderId);
  }

  async list(user: RequestUser, cursor?: number): Promise<BookSourceJobPage> {
    const rows = apiKeyCredentialOf(user)
      ? await this.repository.list(user.id, cursor, await this.libraries.findAccessibleLibraryIds(user))
      : await this.repository.list(user.id, cursor);
    return {
      items: rows.slice(0, 25).map((job) => sourceJobResponse(job, this.progress.read(job.id, user.id))),
      nextCursor: rows.length > 25 ? rows[24]!.id : null,
    };
  }

  async get(id: number, user: RequestUser) {
    return sourceJobResponse(await this.owned(id, user), this.progress.read(id, user.id));
  }

  async cancel(id: number, user: RequestUser) {
    return this.mutate('book_source.cancel', `jobId=${id} userId=${user.id}`, async () => {
      const job = await this.owned(id, user);
      if (job.status === 'awaiting_choice' && job.reviewId) await this.importReviews.discard(job.reviewId, user);
      return sourceJobResponse(await this.repository.cancel(id, user.id));
    });
  }

  async remove(id: number, user: RequestUser) {
    return this.mutate('book_source.remove', `jobId=${id} userId=${user.id}`, async () => {
      if (!user.active) throw new ForbiddenException();
      if (apiKeyCredentialOf(user)) await this.owned(id, user);
      return sourceJobResponse(await this.repository.remove(id, user.id));
    });
  }

  async retry(id: number, user: RequestUser, confirmedImportNotCompleted = false) {
    return this.mutate('book_source.retry', `jobId=${id} userId=${user.id}`, async () => {
      const job = await this.owned(id, user);
      if (!user.active) throw new ForbiddenException();
      if (job.autoFollow) requireFollowPermission(user);
      if (job.sourceBookId.startsWith('qidian:')) await this.downloadPolicy.assertEnabled('qidian');
      else if (!job.sourceBookId.includes(':')) await this.downloadPolicy.assertEnabled('fanqie');
      await this.verifyDestination(job.libraryId, user, job.sourceFile?.filename, job.folderId ?? undefined);
      if (/^github:[a-f0-9]{18}$/.test(job.sourceBookId)) {
        if (!this.github || !job.sourceFile) throw new ServiceUnavailableException('GitHub task snapshot is missing');
        await this.github.assertCurrent(job.sourceFile);
      }
      if (job.sourceBookId.includes(':') && !job.sourceBookId.startsWith('qidian:') && !/^github:[a-f0-9]{18}$/.test(job.sourceBookId))
        await this.rules.get(job.sourceBookId.split(':')[0]!);
      if (!job.sourceBookId.includes(':') && !this.config.tomatoBinaryPath) throw new ServiceUnavailableException('番茄下载器未配置');
      return sourceJobResponse(await (confirmedImportNotCompleted ? this.repository.retry(id, user.id, true) : this.repository.retry(id, user.id)));
    });
  }

  private async owned(id: number, user: RequestUser) {
    const job = await this.repository.owned(id, user.id);
    if (apiKeyCredentialOf(user)) await this.libraries.verifyAccess(user, job.libraryId);
    return job;
  }

  private async mutate(event: string, ids: string, operation: () => Promise<BookSourceJob>) {
    const startedAt = Date.now();
    this.logger.log(`[${event}] [start] ${ids} - task mutation started`);
    try {
      const job = await operation();
      this.logger.log(
        `[${event}] [end] ${ids} durationMs=${Date.now() - startedAt} resultJobId=${job.id} status=${job.status} - task mutation completed`,
      );
      return job;
    } catch (error) {
      this.logger.warn(
        `[${event}] [fail] ${ids} durationMs=${Date.now() - startedAt} errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error))}" - task mutation failed`,
      );
      throw error;
    }
  }
}
