import { BadGatewayException, ConflictException, ForbiddenException, Inject, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { libraryFilePolicy } from '../../common/services/library-file-policy';
import type { ConfigType } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { FollowChapter } from '@bookorbit/types';
import { fullFileSha256 } from '../../common/utils/full-file-sha256.utils';
import { stageFollowBackup } from './book-follow-backup';
import { storageConfig } from '../../config/config';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { AuthService } from '../auth/auth.service';
import { BookService } from '../book/book.service';
import { MetadataService } from '../metadata/metadata.service';
import { ImportReviewService } from '../import-review/import-review.service';
import { ImportFileCommitService } from '../upload/import-file-commit.service';
import { JobChangesService } from '../jobs/job-changes.service';
import { BookFollowRepository } from './book-follow.repository';
import { requireFollowPermission } from './book-follow.service';
import { DownloadSourcePolicy } from './download-source-policy.service';
import { FanqieFollowCatalog } from './fanqie-follow-catalog';
import { BookSerializationService } from './book-serialization.service';
import { TomatoBusyException, TomatoRuntimeService } from './tomato-runtime.service';
import { shouldScheduleFollow, compareFollowCatalog, effectiveSerializationStatus } from './book-follow-policy';
import {
  appendFollowEpub,
  establishFollowBaseline,
  establishFollowBaselineFromReference,
  followEpubTitle,
  FollowBaselineReferenceRequired,
  verifiedAppliedBaseline,
  verifiedAppendBaseline,
} from './book-follow-epub';

@Injectable()
export class BookFollowWorker implements OnModuleDestroy {
  private readonly logger = new Logger(BookFollowWorker.name);
  private readonly workerId = randomUUID();
  private busy = false;
  private scheduling = false;
  private stopping = false;
  private active: { id: number; controller: AbortController; promise: Promise<void> } | null = null;
  constructor(
    private readonly repository: BookFollowRepository,
    private readonly auth: AuthService,
    private readonly books: BookService,
    private readonly metadata: MetadataService,
    private readonly versions: ImportReviewService,
    private readonly commits: ImportFileCommitService,
    private readonly changes: JobChangesService,
    private readonly policy: DownloadSourcePolicy,
    private readonly catalogs: FanqieFollowCatalog,
    private readonly tomato: TomatoRuntimeService,
    private readonly serialization: BookSerializationService,
    @Inject(storageConfig.KEY) private readonly storage: ConfigType<typeof storageConfig>,
  ) {}

  private async user(userId: number, bookId: number) {
    const user = await this.auth.findActingUser(userId);
    if (!user) throw new ForbiddenException('账号已停用');
    requireFollowPermission(user);
    await this.books.verifyBookAccess(bookId, user, 'editor');
    await this.policy.assertEnabled('fanqie');
    return user;
  }

  @Interval(60000)
  async schedule() {
    if (this.stopping || this.scheduling) return;
    this.scheduling = true;
    const startedAt = Date.now();
    let queued = 0;
    let disabled = 0;
    let deferred = 0;
    try {
      const due = await this.repository.due();
      if (!due.length) return;
      this.logger.log(`[book_follow.schedule] [start] batchSize=${due.length} - scheduling due subscriptions`);
      for (const follow of due) {
        try {
          if (
            !follow.activateAfterCheck &&
            !shouldScheduleFollow(follow.sourceStatus, follow.statusOverride, follow.autoEnabled, follow.availableChapters)
          ) {
            await this.repository.rescheduleDue(follow, 'disable');
            disabled++;
            continue;
          }
          const user = await this.user(follow.userId, follow.bookId);
          const file = await this.books.verifyFileAccess(follow.fileId, user);
          if (libraryFilePolicy.isReadOnly(file.libraryId, file.readOnly)) {
            await this.repository.rescheduleDue(follow, 'disable');
            disabled++;
            continue;
          }
          await this.repository.enqueue(follow, follow.activateAfterCheck ? 'check' : 'automatic');
          queued++;
          this.changes.notify({ type: 'book-follow', ownerId: follow.userId, state: true });
        } catch (error) {
          deferred++;
          await this.repository.rescheduleDue(follow, error instanceof ConflictException ? 'busy' : 'defer');
          this.logger.warn(
            `[book_follow.schedule] [fail] bookId=${follow.bookId} userId=${follow.userId} durationMs=${Date.now() - startedAt} errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error))}" - scheduling deferred`,
          );
        }
      }
      this.logger.log(
        `[book_follow.schedule] [end] durationMs=${Date.now() - startedAt} queued=${queued} disabled=${disabled} deferred=${deferred} - due subscriptions processed`,
      );
    } catch (error) {
      this.logger.warn(
        `[book_follow.schedule] [fail] durationMs=${Date.now() - startedAt} errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error))}" - scheduling batch failed`,
      );
    } finally {
      this.scheduling = false;
    }
  }

  @Interval(2000)
  async tick() {
    if (this.stopping || this.busy) return;
    this.busy = true;
    try {
      const active = this.active;
      if (active) {
        const job = await this.repository.heartbeat(active.id, this.workerId);
        if (this.active === active && (!job || job.cancelRequested)) active.controller.abort();
        return;
      }
      if (this.tomato.isDownloading) return;
      const job = await this.repository.claim(this.workerId);
      if (!job) return;
      if (this.stopping) {
        await this.repository.defer(job.id, this.workerId);
        return;
      }
      const controller = new AbortController();
      const promise = this.run(job, controller.signal)
        .catch((error: unknown) => {
          this.logger.error(
            `[book_follow.queue] [fail] jobId=${job.id} durationMs=0 errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(error instanceof Error && error.cause instanceof Error ? error.cause.message : String(error))}" - task outcome could not be persisted`,
          );
        })
        .finally(() => {
          this.active = null;
        });
      this.active = { id: job.id, controller, promise };
    } catch (error) {
      this.active?.controller.abort(new Error('追更任务心跳续期失败，请重试'));
      this.logger.warn(
        `[book_follow.queue] [fail] durationMs=0 errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(error instanceof Error && error.cause instanceof Error ? error.cause.message : String(error))}" - queue poll failed`,
      );
    } finally {
      this.busy = false;
    }
  }

  private async run(job: NonNullable<Awaited<ReturnType<BookFollowRepository['claim']>>>, signal: AbortSignal) {
    const startedAt = Date.now();
    let directory: string | null = null;
    let committing = false;
    let cancelled = false;
    let backup: Awaited<ReturnType<typeof stageFollowBackup>> | undefined;
    this.logger.log(
      `[book_follow.job] [start] jobId=${job.id} bookId=${job.bookId} userId=${job.userId} operation=${job.operation} - follow task started`,
    );
    this.changes.notify({ type: 'book-follow', ownerId: job.userId, state: true });
    try {
      const user = await this.user(job.userId, job.bookId);
      const follow = await this.repository.target(job.followId, job.userId);
      if (
        job.operation === 'automatic' &&
        !shouldScheduleFollow(follow.sourceStatus, follow.statusOverride, follow.autoEnabled, follow.availableChapters)
      ) {
        await this.repository.finish(job.id, this.workerId, 'cancelled');
        return;
      }
      const file = await this.books.verifyFileAccess(follow.fileId, user);
      if (file.bookId !== job.bookId || file.format !== 'epub') throw new ConflictException('追更目标已改变');
      if (job.operation !== 'check') libraryFilePolicy.assertWritable(file.libraryId, file.readOnly);
      const version = await this.versions.fileVersion(follow.fileId, user);
      const catalog = await this.catalogs.fetch(follow.sourceBookId, signal);
      signal.throwIfAborted();
      await this.user(job.userId, job.bookId);
      signal.throwIfAborted();
      if (catalog.status === 'unknown' && !follow.statusOverride && (follow.activateAfterCheck || follow.autoEnabled))
        throw new BadGatewayException('未能确认来源的连载状态，已保留原状态和自动追更计划');
      const status = {
        sourceStatus: catalog.status,
        statusEvidence: catalog.statusEvidence,
        checkedAt: new Date(),
      };
      const patch = (values: Parameters<BookFollowRepository['patch']>[2]) =>
        this.repository.patch(follow.id, job.userId, values, { id: job.id, workerId: this.workerId });
      const applied =
        !follow.chapters.length || follow.baselineSha256 !== version.sha256
          ? await this.serialization.verifiedChapters(job.bookId, follow.fileId, catalog, version.sha256)
          : null;
      if (
        job.operation === 'check' &&
        !applied &&
        !follow.autoEnabled &&
        !follow.chapters.length &&
        !follow.availableChapters &&
        !follow.reviewReason &&
        effectiveSerializationStatus(catalog.status, follow.statusOverride) === 'completed'
      ) {
        if (catalog.status !== 'unknown') await this.metadata.synchronizeSerializationTags(job.bookId, 'completed');
        await this.repository.finish(job.id, this.workerId, 'completed', null, {
          ...status,
          reviewReason: null,
          autoEnabled: false,
          activateAfterCheck: false,
          nextCheckAt: null,
        });
        return;
      }
      let baseline = follow.chapters;
      let referencePath: string | undefined;
      let aliasTitle: string | undefined;
      if (!baseline.length && applied) {
        baseline = await verifiedAppliedBaseline(file.absolutePath, catalog, applied);
      } else if (!baseline.length) {
        try {
          baseline = await establishFollowBaseline(file.absolutePath, catalog);
        } catch (error) {
          if (!(error instanceof FollowBaselineReferenceRequired)) throw error;
          const identities = await this.repository.candidates(job.bookId);
          if (!identities.some((identity) => identity.sourceBookId === follow.sourceBookId))
            throw new ConflictException('原始来源身份缺失，不能按书名关联');
          await this.user(job.userId, job.bookId);
          await mkdir(join(this.storage.appDataPath, 'follow-staging'), { recursive: true, mode: 0o700 });
          directory = await mkdtemp(join(this.storage.appDataPath, 'follow-staging', `${job.id}-`));
          await this.repository.progress(job.id, this.workerId, { phase: 'downloading', done: 0, total: catalog.chapters.length });
          const reference = await this.tomato.download(follow.sourceBookId, signal);
          signal.throwIfAborted();
          await this.user(job.userId, job.bookId);
          referencePath = join(directory, 'reference.epub');
          await writeFile(referencePath, reference.content, { mode: 0o600 });
          baseline = await establishFollowBaselineFromReference(file.absolutePath, referencePath, catalog, true);
          aliasTitle = await followEpubTitle(file.absolutePath);
        }
      } else if (follow.baselineSha256 !== version.sha256) {
        if (!applied) throw new ConflictException('本地文件发生变化，请重新核对目录映射');
        baseline = await verifiedAppendBaseline(file.absolutePath, catalog, baseline, applied);
      }
      if (baseline !== follow.chapters) {
        if ((await this.versions.fileVersion(follow.fileId, user)).sha256 !== version.sha256)
          throw new ConflictException('建立目录映射时文件发生变化');
      }
      const comparison = compareFollowCatalog(baseline, catalog);
      if (comparison.state === 'needs-review') throw new ConflictException([comparison.reason, comparison.position].filter(Boolean).join(':'));
      signal.throwIfAborted();
      const manualMapping = job.operation === 'check' && !follow.activateAfterCheck && !follow.chapters.length;
      await this.serialization.observe(job.bookId, follow.fileId, catalog, version.sha256, baseline, manualMapping);
      if (aliasTitle) await this.serialization.rememberAlias(job.bookId, follow.fileId, follow.sourceBookId, aliasTitle);
      if (catalog.status !== 'unknown')
        await this.metadata.synchronizeSerializationTags(job.bookId, effectiveSerializationStatus(catalog.status, follow.statusOverride));
      const completed = effectiveSerializationStatus(catalog.status, follow.statusOverride) === 'completed';
      const checkOnly = !comparison.added.length || job.operation === 'check';
      const activate =
        follow.activateAfterCheck &&
        catalog.status === 'ongoing' &&
        !follow.statusOverride &&
        !libraryFilePolicy.isReadOnly(file.libraryId, file.readOnly);
      const values = {
        ...status,
        ...(baseline !== follow.chapters ? { chapters: baseline, baselineSha256: version.sha256 } : {}),
        ...(follow.activateAfterCheck
          ? {
              activateAfterCheck: false,
              autoEnabled: activate,
              nextCheckAt: activate ? new Date(Date.now() + (comparison.added.length ? 0 : follow.intervalHours * 3600000)) : null,
            }
          : {}),
        availableChapters: comparison.added.length,
        ...(checkOnly ? { reviewReason: null } : {}),
        ...(completed && !comparison.added.length ? { autoEnabled: false, nextCheckAt: null } : {}),
      };
      if (checkOnly) {
        await this.repository.finish(job.id, this.workerId, 'completed', null, values);
        return;
      }
      await patch(values);
      if (
        comparison.added.some((chapter) => chapter.restricted) ||
        (catalog.restrictedChapters && !catalog.chapters.some((chapter) => chapter.restricted !== undefined))
      )
        throw new ConflictException('新增目录包含受限章节，未更新原文件');
      const wordCounts = await this.chapterWordCounts(
        follow.sourceBookId,
        comparison.added.filter((chapter) => chapter.webReaderLocked),
        signal,
      );
      const parent = join(this.storage.appDataPath, 'follow-staging');
      await mkdir(parent, { recursive: true, mode: 0o700 });
      directory ??= await mkdtemp(join(parent, `${job.id}-`));
      const incoming = referencePath ?? join(directory, 'incoming.epub');
      if (!referencePath) {
        await this.repository.progress(job.id, this.workerId, { phase: 'downloading', done: 0, total: catalog.chapters.length });
        const downloaded = await this.downloadWithProgress(follow.sourceBookId, job.id, catalog.chapters.length, signal);
        await writeFile(incoming, downloaded.content, { mode: 0o600 });
      }
      await this.repository.progress(job.id, this.workerId, { phase: 'validating' });
      const output = join(directory, 'updated.epub');
      const fresh = await this.catalogs.fetch(follow.sourceBookId, signal);
      const recheck = compareFollowCatalog(catalog.chapters, fresh);
      if (recheck.state === 'needs-review') throw new ConflictException([recheck.reason, recheck.position].filter(Boolean).join(':'));
      if (fresh.chapters.slice(baseline.length).some((chapter) => chapter.restricted))
        throw new ConflictException('新增目录包含受限章节，未更新原文件');
      if (
        (completed && fresh.status !== catalog.status && !follow.statusOverride) ||
        recheck.added.length ||
        fresh.chapters.some((chapter, index) => {
          const previous = catalog.chapters[index]!;
          return (
            chapter.title !== previous.title || chapter.webReaderLocked !== previous.webReaderLocked || chapter.restricted !== previous.restricted
          );
        })
      )
        throw new BadGatewayException('下载期间源目录已变化，未更新原文件，请稍后重试');
      const snapshot = await appendFollowEpub(file.absolutePath, incoming, output, baseline, catalog, wordCounts);
      signal.throwIfAborted();
      const currentUser = await this.user(job.userId, job.bookId);
      const currentJob = await this.repository.heartbeat(job.id, this.workerId);
      if (!currentJob || currentJob.cancelRequested) {
        signal.throwIfAborted();
        cancelled = true;
        throw new DOMException('任务已取消', 'AbortError');
      }
      const backupRoot = join(this.storage.appDataPath, 'follow-backups', `${job.bookId}-${follow.fileId}`);
      const expectedOutput = await fullFileSha256(output);
      backup = await stageFollowBackup(backupRoot, file.absolutePath, version.sha256, job.id);
      signal.throwIfAborted();
      if (!(await this.repository.beginCommit(job.id, this.workerId))) {
        cancelled = true;
        throw new DOMException('任务已取消', 'AbortError');
      }
      committing = true;
      await this.commits.replace(
        { bookId: job.bookId, fileId: follow.fileId, expectedSha256: version.sha256, incoming: output, format: 'epub' },
        currentUser,
      );
      const updated = await this.versions.fileVersion(follow.fileId, currentUser);
      if (updated.sha256 !== expectedOutput) throw new ConflictException('写入后文件与已验证的 EPUB 不一致');
      await backup.promote();
      await this.serialization.applied(job.bookId, follow.fileId, updated.sha256, snapshot);
      await this.repository.finish(job.id, this.workerId, 'completed', null, {
        chapters: snapshot,
        baselineSha256: updated.sha256,
        availableChapters: 0,
        reviewReason: null,
        ...(completed ? { autoEnabled: false, nextCheckAt: null } : {}),
      });
    } catch (error) {
      if (!committing && (error instanceof TomatoBusyException || (this.stopping && signal.aborted))) {
        await this.repository.defer(job.id, this.workerId);
        return;
      }
      const heartbeatFailed = signal.aborted && signal.reason instanceof Error && signal.reason.name !== 'AbortError';
      const message = heartbeatFailed ? signal.reason.message : error instanceof Error ? error.message : '追更失败';
      const status =
        committing || error instanceof ConflictException ? 'needs-you' : !heartbeatFailed && (signal.aborted || cancelled) ? 'cancelled' : 'failed';
      await this.repository.finish(
        job.id,
        this.workerId,
        status,
        committing ? '写入结果未确认，请核对原书与备份' : sanitizeLogValue(message).slice(0, 500),
      );
      this.logger.warn(
        `[book_follow.job] [fail] jobId=${job.id} bookId=${job.bookId} userId=${job.userId} durationMs=${Date.now() - startedAt} errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(message)}" - follow task did not complete`,
      );
    } finally {
      if (!committing) await backup?.discard();
      if (directory) await rm(directory, { recursive: true, force: true });
      this.changes.notify({ type: 'book-follow', ownerId: job.userId, state: true });
      this.logger.log(
        `[book_follow.job] [end] jobId=${job.id} bookId=${job.bookId} userId=${job.userId} durationMs=${Date.now() - startedAt} fileCommitStarted=${committing} - follow task finished`,
      );
    }
  }

  private async chapterWordCounts(sourceBookId: string, chapters: FollowChapter[], signal: AbortSignal) {
    const counts = new Map<string, number>();
    const controller = new AbortController();
    const batch = AbortSignal.any([signal, controller.signal]);
    let next = 0;
    const verify = async () => {
      try {
        while (!batch.aborted && next < chapters.length) {
          const chapter = chapters[next++]!;
          counts.set(chapter.id, await this.catalogs.chapterWordCount(sourceBookId, chapter, batch));
          if (next < chapters.length) await delay(500, undefined, { signal: batch });
        }
      } catch (error) {
        controller.abort(error);
      }
    };
    await Promise.all(Array.from({ length: Math.min(3, chapters.length) }, verify));
    batch.throwIfAborted();
    return counts;
  }

  private async downloadWithProgress(sourceBookId: string, jobId: number, total: number, signal: AbortSignal) {
    let pending: Promise<void> | null = null;
    let lastWriteAt = 0;
    let lastDone = -1;
    try {
      return await this.tomato.download(sourceBookId, signal, (progress) => {
        const done = progress.completedChapters;
        if (done === undefined || done === lastDone || pending || Date.now() - lastWriteAt < 2000) return;
        lastWriteAt = Date.now();
        lastDone = done;
        pending = this.repository
          .progress(jobId, this.workerId, { done, total: progress.totalChapters ?? total })
          .catch((error: unknown) => {
            this.logger.warn(
              `[book_follow.progress] [fail] jobId=${jobId} durationMs=${Date.now() - lastWriteAt} errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error))}" - progress write failed`,
            );
          })
          .finally(() => {
            pending = null;
          });
      });
    } finally {
      await Promise.resolve(pending);
    }
  }

  async onModuleDestroy() {
    this.stopping = true;
    this.active?.controller.abort();
    await this.active?.promise;
  }
}
