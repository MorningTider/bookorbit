import { mkdtemp, readdir, rm, stat, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Test } from '@nestjs/testing';
import { BookFollowWorker } from './book-follow-worker.service';
import { BookSerializationService } from './book-serialization.service';
import { BookFollowRepository } from './book-follow.repository';
import { AuthService } from '../auth/auth.service';
import { BookService } from '../book/book.service';
import { MetadataService } from '../metadata/metadata.service';
import { ImportReviewService } from '../import-review/import-review.service';
import { ImportFileCommitService } from '../upload/import-file-commit.service';
import { JobChangesService } from '../jobs/job-changes.service';
import { DownloadSourcePolicy } from './download-source-policy.service';
import { FanqieFollowCatalog } from './fanqie-follow-catalog';
import { TomatoRuntimeService } from './tomato-runtime.service';
import { storageConfig } from '../../config/config';

describe('book follow worker orchestration', () => {
  const chapters = [{ id: '101', title: '第一章', href: 'OEBPS/101.xhtml', sha256: 'chapter-hash' }];
  const follow = {
    id: 2,
    bookId: 10,
    userId: 1,
    fileId: 20,
    sourceBookId: '1234567890123456',
    sourceStatus: 'ongoing',
    statusOverride: null,
    autoEnabled: true,
    chapters,
    baselineSha256: 'file-hash',
    availableChapters: 0,
  };
  const job = { id: 3, followId: 2, bookId: 10, userId: 1, operation: 'check', status: 'running', cancelRequested: false };
  const repo = {
    claim: vi.fn(),
    target: vi.fn(),
    patch: vi.fn(),
    finish: vi.fn(),
    defer: vi.fn(),
    due: vi.fn(),
    rescheduleDue: vi.fn(),
    enqueue: vi.fn(),
    heartbeat: vi.fn(),
    progress: vi.fn(),
  };
  const auth = { findActingUser: vi.fn() };
  const books = { verifyBookAccess: vi.fn(), verifyFileAccess: vi.fn() };
  const metadata = { synchronizeSerializationTags: vi.fn() };
  const versions = { fileVersion: vi.fn() };
  const commits = { replace: vi.fn() };
  const policy = { assertEnabled: vi.fn() };
  const catalogs = { fetch: vi.fn(), chapterWordCount: vi.fn() };
  const tomato = { withDownload: vi.fn<TomatoRuntimeService['withDownload']>() };
  let worker: BookFollowWorker;
  let directory: string;
  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'book-follow-worker-'));
    for (const object of [repo, auth, books, metadata, versions, commits, policy, catalogs, tomato])
      for (const mock of Object.values(object)) mock.mockReset();
    tomato.withDownload.mockImplementation(async (_id, _signal, _progress, useFile) => {
      const file = join(directory, 'download.epub');
      await writeFile(file, 'fixture');
      return useFile(file, 'fixture');
    });
    repo.progress.mockResolvedValue(undefined);
    repo.claim.mockResolvedValue(job);
    repo.target.mockResolvedValue(follow);
    repo.due.mockResolvedValue([]);
    auth.findActingUser.mockResolvedValue({ id: 1, active: true, isSuperuser: true });
    books.verifyFileAccess.mockResolvedValue({ id: 20, bookId: 10, format: 'epub', absolutePath: '/not-read-for-established-mapping.epub' });
    versions.fileVersion.mockResolvedValue({ sha256: 'file-hash' });
    catalogs.fetch.mockResolvedValue({
      status: 'completed',
      statusEvidence: '已完结',
      restrictedChapters: 0,
      chapters: chapters.map(({ id, title }) => ({ id, title })),
    });
    const module = await Test.createTestingModule({
      providers: [
        BookFollowWorker,
        { provide: BookFollowRepository, useValue: repo },
        { provide: AuthService, useValue: auth },
        { provide: BookService, useValue: books },
        { provide: MetadataService, useValue: metadata },
        { provide: ImportReviewService, useValue: versions },
        { provide: ImportFileCommitService, useValue: commits },
        { provide: JobChangesService, useValue: { notify: vi.fn() } },
        { provide: DownloadSourcePolicy, useValue: policy },
        { provide: FanqieFollowCatalog, useValue: catalogs },
        { provide: TomatoRuntimeService, useValue: tomato },
        { provide: BookSerializationService, useValue: { observe: vi.fn(), applied: vi.fn(), verifiedChapters: vi.fn().mockResolvedValue(null) } },
        { provide: storageConfig.KEY, useValue: { appDataPath: directory } },
      ],
    }).compile();
    worker = module.get(BookFollowWorker);
  });
  async function run() {
    await worker.tick();
    await vi.waitFor(() => expect(repo.finish).toHaveBeenCalled());
  }
  it.each(['ongoing', 'completed'])('activates import opt-in only after a valid ongoing check (%s)', async (status) => {
    repo.target.mockResolvedValue({ ...follow, autoEnabled: false, sourceStatus: 'unknown', activateAfterCheck: true, intervalHours: 3 });
    catalogs.fetch.mockResolvedValue({ status, restrictedChapters: 0, chapters });
    const start = Date.now();
    await run();
    expect(repo.finish).toHaveBeenCalledWith(
      3,
      expect.any(String),
      'completed',
      null,
      expect.objectContaining({
        autoEnabled: status === 'ongoing',
        activateAfterCheck: false,
        nextCheckAt: status === 'ongoing' ? expect.any(Date) : null,
      }),
    );
    if (status === 'ongoing') {
      const next = repo.finish.mock.lastCall?.[4].nextCheckAt;
      expect(next.getTime()).toBeGreaterThanOrEqual(start + 3 * 3600000);
      expect(next.getTime()).toBeLessThanOrEqual(Date.now() + 3 * 3600000);
    }
    expect(tomato.withDownload).not.toHaveBeenCalled();
  });
  it('rechecks a pending opt-in without starting a download', async () => {
    const pending = { ...follow, autoEnabled: false, activateAfterCheck: true, sourceStatus: 'unknown' };
    repo.due.mockResolvedValue([pending]);
    await worker.schedule();
    expect(repo.enqueue).toHaveBeenCalledWith(pending, 'check');
    expect(tomato.withDownload).not.toHaveBeenCalled();
  });
  it('does not consume the opt-in when status evidence is missing', async () => {
    repo.target.mockResolvedValue({ ...follow, autoEnabled: false, sourceStatus: 'unknown', activateAfterCheck: true });
    catalogs.fetch.mockResolvedValue({ status: 'unknown', chapters });
    await run();
    expect(repo.finish).toHaveBeenCalledWith(3, expect.any(String), 'failed', expect.stringContaining('连载状态'));
    expect(repo.patch).not.toHaveBeenCalled();
  });
  it('does not classify provider aborts as a user cancellation', async () => {
    catalogs.fetch.mockRejectedValue(new DOMException('请求超时', 'AbortError'));
    await run();
    expect(repo.finish).toHaveBeenCalledWith(3, expect.any(String), 'failed', '请求超时');
  });
  it('requeues a scheduled check interrupted by graceful shutdown', async () => {
    repo.claim.mockResolvedValue({ ...job, operation: 'automatic' });
    catalogs.fetch.mockImplementation(
      (_id, signal: AbortSignal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new DOMException('Worker stopped', 'AbortError')), { once: true });
        }),
    );
    await worker.tick();
    await vi.waitFor(() => expect(catalogs.fetch).toHaveBeenCalled());
    await worker.onModuleDestroy();
    expect(repo.defer).toHaveBeenCalledWith(3, expect.any(String));
    expect(repo.finish).not.toHaveBeenCalled();
  });
  it('stops issuing chapter checks on the first failure and waits for the in-flight checks', async () => {
    repo.claim.mockResolvedValue({ ...job, operation: 'automatic' });
    const locked = Array.from({ length: 30 }, (_, i) => ({ id: String(102 + i), title: '新章', webReaderLocked: true }));
    catalogs.fetch.mockResolvedValue({ status: 'ongoing', chapters: [...chapters, ...locked], restrictedChapters: 0 });
    let inFlight = 0;
    catalogs.chapterWordCount.mockImplementation(async (_id, chapter: { id: string }, signal: AbortSignal) => {
      if (chapter.id === '102') throw new Error('章节访问检查失败 (HTTP 445)');
      inFlight++;
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, 10);
        signal.addEventListener(
          'abort',
          () => {
            clearTimeout(t);
            resolve();
          },
          { once: true },
        );
      });
      inFlight--;
      return 5;
    });
    await run();
    expect(inFlight).toBe(0);
    expect(catalogs.chapterWordCount.mock.calls.length).toBeLessThanOrEqual(3);
    expect(repo.finish).toHaveBeenCalledWith(3, expect.any(String), 'failed', '章节访问检查失败 (HTTP 445)');
    expect(tomato.withDownload).not.toHaveBeenCalled();
  });
  it('stages a large download privately and waits for the active progress write before validating', async () => {
    let finishWrite!: () => void;
    repo.progress.mockResolvedValueOnce(undefined).mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishWrite = resolve;
        }),
    );
    const incoming = join(directory, 'incoming.epub');
    const download = join(directory, 'download.epub');
    const size = 65 * 1024 ** 2;
    await writeFile(download, 'fixture', { mode: 0o644 });
    await truncate(download, size);
    tomato.withDownload.mockImplementation((_id, _signal, progress, useFile) => {
      for (let done = 0; done < 1000; done++) progress!({ phase: 'downloading', completedChapters: done, totalChapters: 1000 });
      return useFile(download, 'fixture');
    });
    let finished = false;
    const result = worker['stageDownload'](follow.sourceBookId, 3, 1000, incoming, new AbortController().signal).then(() => {
      finished = true;
    });
    await vi.waitFor(async () => expect((await stat(incoming)).size).toBe(size));
    expect(repo.progress).toHaveBeenCalledTimes(2);
    expect(finished).toBe(false);
    finishWrite();
    await result;
    expect(finished).toBe(true);
    expect((await stat(incoming)).mode & 0o777).toBe(0o600);
  });
  it('discards the staged download when cancelled before validation', async () => {
    repo.claim.mockResolvedValue({ ...job, operation: 'update' });
    catalogs.fetch.mockResolvedValue({ status: 'ongoing', restrictedChapters: 0, chapters: [...chapters, { id: '102', title: '新章' }] });
    tomato.withDownload.mockImplementation(async (_id, _signal, _progress, useFile) => {
      const file = join(directory, 'download.epub');
      await writeFile(file, 'fixture');
      await useFile(file, 'fixture');
      worker['active']!.controller.abort();
    });
    await worker.tick();
    await worker['active']!.promise;
    expect(repo.finish).toHaveBeenCalledWith(job.id, expect.any(String), 'cancelled', expect.any(String));
    expect(catalogs.fetch).toHaveBeenCalledTimes(1);
    expect(commits.replace).not.toHaveBeenCalled();
    expect(await readdir(join(directory, 'follow-staging'))).toEqual([]);
  });
  it('does not dereference a job that finishes while its heartbeat is pending', async () => {
    const controller = new AbortController();
    worker['active'] = { id: 3, controller, promise: Promise.resolve() };
    repo.heartbeat.mockImplementation(() => {
      worker['active'] = null;
      return Promise.resolve(undefined);
    });
    await worker.tick();
    expect(controller.signal.aborted).toBe(false);
  });
  it('reports a heartbeat failure as a failure rather than user cancellation', async () => {
    repo.claim.mockResolvedValue({ ...job, operation: 'update' });
    catalogs.fetch.mockResolvedValue({ status: 'ongoing', restrictedChapters: 0, chapters: [...chapters, { id: '102', title: '新章' }] });
    tomato.withDownload.mockImplementation(
      (_id, signal: AbortSignal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new DOMException('番茄下载已取消', 'AbortError')), { once: true });
        }),
    );
    await worker.tick();
    await vi.waitFor(() => expect(tomato.withDownload).toHaveBeenCalled());
    repo.heartbeat.mockRejectedValue(new Error('database timeout'));
    await worker.tick();
    await vi.waitFor(() => expect(repo.finish).toHaveBeenCalledWith(3, expect.any(String), 'failed', '追更任务心跳续期失败，请重试'));
    expect(commits.replace).not.toHaveBeenCalled();
  });
  it('checks web-preview chapter access before downloading and preserves the file on failure', async () => {
    repo.claim.mockResolvedValue({ ...job, operation: 'update' });
    catalogs.fetch.mockResolvedValue({
      status: 'ongoing',
      restrictedChapters: 0,
      chapters: [...chapters, { id: '102', title: '新章', webReaderLocked: true }],
    });
    catalogs.chapterWordCount.mockRejectedValue(new Error('access denied'));
    await run();
    expect(catalogs.chapterWordCount).toHaveBeenCalledWith(follow.sourceBookId, expect.objectContaining({ id: '102' }), expect.any(AbortSignal));
    expect(tomato.withDownload).not.toHaveBeenCalled();
    expect(commits.replace).not.toHaveBeenCalled();
  });
  it('tags explicitly completed books and stops a caught-up subscription without downloading or changing files', async () => {
    await run();
    expect(metadata.synchronizeSerializationTags).toHaveBeenCalledWith(10, 'completed');
    expect(repo.finish).toHaveBeenCalledWith(
      3,
      expect.any(String),
      'completed',
      null,
      expect.objectContaining({ autoEnabled: false, nextCheckAt: null }),
    );
    expect(repo.finish).toHaveBeenCalledWith(3, expect.any(String), 'completed', null, expect.any(Object));
    expect(tomato.withDownload).not.toHaveBeenCalled();
    expect(commits.replace).not.toHaveBeenCalled();
  });
  it('retains an enabled subscription and does not claim completion when the source temporarily loses its status', async () => {
    repo.claim.mockResolvedValue({ ...job, operation: 'automatic' });
    catalogs.fetch.mockResolvedValue({ status: 'unknown', statusEvidence: null, restrictedChapters: 0, chapters });
    await run();
    expect(metadata.synchronizeSerializationTags).not.toHaveBeenCalled();
    expect(tomato.withDownload).not.toHaveBeenCalled();
    expect(repo.patch).not.toHaveBeenCalled();
    expect(repo.finish).toHaveBeenCalledWith(3, expect.any(String), 'failed', expect.stringContaining('连载状态'));
  });
  it('detects new final chapters during a manual check without prematurely ending the subscription', async () => {
    catalogs.fetch.mockResolvedValue({
      status: 'completed',
      statusEvidence: '已完结',
      restrictedChapters: 0,
      chapters: [...chapters, { id: '102', title: '结局' }],
    });
    await run();
    expect(repo.finish).toHaveBeenCalledWith(
      3,
      expect.any(String),
      'completed',
      null,
      expect.objectContaining({ availableChapters: 1, reviewReason: null, sourceStatus: 'completed' }),
    );
    expect(repo.finish).not.toHaveBeenCalledWith(3, expect.any(String), 'completed', null, expect.objectContaining({ autoEnabled: false }));
    expect(tomato.withDownload).not.toHaveBeenCalled();
  });
  it('clears legacy title conflicts on a safe check, leaving user preferences alone', async () => {
    repo.target.mockResolvedValue({ ...follow, autoEnabled: false, reviewReason: 'chapter-changed' });
    catalogs.fetch.mockResolvedValue({
      status: 'ongoing',
      chapters: [
        { id: '101', title: '更新后的章名' },
        { id: '102', title: '新增章节' },
      ],
    });
    await run();
    expect(repo.finish).toHaveBeenCalledWith(
      3,
      expect.any(String),
      'completed',
      null,
      expect.objectContaining({ availableChapters: 1, reviewReason: null }),
    );
    expect(repo.finish).toHaveBeenCalledWith(3, expect.any(String), 'completed', null, expect.any(Object));
    expect(tomato.withDownload).not.toHaveBeenCalled();
  });
  it('does not download for an automatic title correction without new chapters', async () => {
    repo.claim.mockResolvedValue({ ...job, operation: 'automatic' });
    catalogs.fetch.mockResolvedValue({ status: 'ongoing', chapters: [{ id: '101', title: '第二章' }] });
    await run();
    expect(repo.finish).toHaveBeenCalledWith(3, expect.any(String), 'completed', null, expect.any(Object));
    expect(repo.finish).not.toHaveBeenCalledWith(3, expect.any(String), 'completed', null, expect.objectContaining({ autoEnabled: false }));
    expect(tomato.withDownload).not.toHaveBeenCalled();
  });
  it.each([
    { label: 'renamed', chapters: [...chapters, { id: '102', title: '修正标题' }], status: 'failed' },
    { label: 'replaced', chapters: [...chapters, { id: '103', title: '新章' }], status: 'needs-you' },
    { label: 'removed', chapters, status: 'needs-you' },
    { label: 'restricted', chapters: [...chapters, { id: '102', title: '新章', restricted: true }], status: 'needs-you' },
  ])('distinguishes a $label chapter while the reference file was downloading', async (scenario) => {
    repo.claim.mockResolvedValue({ ...job, operation: 'automatic' });
    catalogs.fetch
      .mockResolvedValueOnce({ status: 'ongoing', chapters: [...chapters, { id: '102', title: '新章' }] })
      .mockResolvedValueOnce({ status: 'ongoing', chapters: scenario.chapters });
    await run();
    expect(repo.finish).toHaveBeenCalledWith(3, expect.any(String), scenario.status, expect.any(String));
    expect(commits.replace).not.toHaveBeenCalled();
  });
  it('retries a reopened book when final status changes before commit', async () => {
    repo.claim.mockResolvedValue({ ...job, operation: 'automatic' });
    const list = [...chapters, { id: '102', title: '新章' }];
    catalogs.fetch.mockResolvedValueOnce({ status: 'completed', chapters: list }).mockResolvedValueOnce({ status: 'ongoing', chapters: list });
    await run();
    expect(repo.finish).toHaveBeenCalledWith(3, expect.any(String), 'failed', expect.any(String));
    expect(commits.replace).not.toHaveBeenCalled();
  });
  it('does not persist an incomplete completion state when initial mapping fails', async () => {
    repo.claim.mockResolvedValue({ ...job, operation: 'automatic' });
    repo.target.mockResolvedValue({ ...follow, chapters: [] });
    await run();
    expect(repo.patch).not.toHaveBeenCalled();
    expect(commits.replace).not.toHaveBeenCalled();
  });
  it('reports the first displaced ID even with a matching title', async () => {
    repo.claim.mockResolvedValue({ ...job, operation: 'automatic' });
    catalogs.fetch.mockResolvedValue({ status: 'ongoing', chapters: [{ id: '102', title: '第一章' }, ...chapters] });
    await run();
    expect(repo.finish).toHaveBeenCalledWith(3, expect.any(String), 'needs-you', 'chapter-changed:1');
    expect(tomato.withDownload).not.toHaveBeenCalled();
  });
  it('blocks writes when the local file changed and exposes a needs-review outcome', async () => {
    versions.fileVersion.mockResolvedValue({ sha256: 'locally-edited' });
    await run();
    expect(repo.finish).toHaveBeenCalledWith(3, expect.any(String), 'needs-you', '本地文件发生变化，请重新核对目录映射');
    expect(commits.replace).not.toHaveBeenCalled();
  });
  it('rechecks account permissions before querying or downloading', async () => {
    auth.findActingUser.mockResolvedValue({ id: 1, active: true, isSuperuser: false, permissions: [] });
    await run();
    expect(catalogs.fetch).not.toHaveBeenCalled();
    expect(commits.replace).not.toHaveBeenCalled();
  });
  it('rechecks permission after a provider request before writing completion tags', async () => {
    auth.findActingUser.mockResolvedValueOnce({ id: 1, active: true, isSuperuser: true }).mockResolvedValue(null);
    await run();
    expect(catalogs.fetch).toHaveBeenCalled();
    expect(metadata.synchronizeSerializationTags).not.toHaveBeenCalled();
    expect(commits.replace).not.toHaveBeenCalled();
  });
  it('persists completion status even when restricted chapters prevent file updates', async () => {
    catalogs.fetch.mockResolvedValue({ status: 'completed', statusEvidence: '已完结', restrictedChapters: 1, chapters });
    await run();
    expect(repo.finish).toHaveBeenCalledWith(
      3,
      expect.any(String),
      'completed',
      null,
      expect.objectContaining({ sourceStatus: 'completed', statusEvidence: '已完结' }),
    );
    expect(metadata.synchronizeSerializationTags).toHaveBeenCalledWith(10, 'completed');
    expect(commits.replace).not.toHaveBeenCalled();
  });
  it('checks final chapter availability for a mapped completed book even with automatic follow off', async () => {
    repo.target.mockResolvedValue({ ...follow, autoEnabled: false });
    catalogs.fetch.mockResolvedValue({
      status: 'completed',
      statusEvidence: '已完结',
      restrictedChapters: 0,
      chapters: [...chapters, { id: '102', title: '末章' }],
    });
    await run();
    expect(repo.finish).toHaveBeenCalledWith(3, expect.any(String), 'completed', null, expect.objectContaining({ availableChapters: 1 }));
    expect(repo.finish).toHaveBeenCalledWith(3, expect.any(String), 'completed', null, expect.any(Object));
    expect(tomato.withDownload).not.toHaveBeenCalled();
  });
  it('confirms a completed unsubscribed book without mapping or flagging old restricted chapters', async () => {
    repo.target.mockResolvedValue({ ...follow, autoEnabled: false, chapters: [] });
    catalogs.fetch.mockResolvedValue({ status: 'completed', statusEvidence: '已完结', restrictedChapters: 1, chapters });
    await run();
    expect(metadata.synchronizeSerializationTags).toHaveBeenCalledWith(10, 'completed');
    expect(repo.finish).toHaveBeenCalledWith(
      3,
      expect.any(String),
      'completed',
      null,
      expect.objectContaining({ reviewReason: null, autoEnabled: false, nextCheckAt: null }),
    );
    expect(tomato.withDownload).not.toHaveBeenCalled();
    expect(commits.replace).not.toHaveBeenCalled();
  });
  it('does not schedule unknown, complete or manually completed subscriptions', async () => {
    repo.due.mockResolvedValue([
      { ...follow, sourceStatus: 'unknown' },
      { ...follow, sourceStatus: 'completed' },
      { ...follow, statusOverride: 'completed' },
    ]);
    await worker.schedule();
    expect(repo.enqueue).not.toHaveBeenCalled();
    expect(repo.rescheduleDue).toHaveBeenCalledTimes(3);
  });
  it('schedules an outstanding final update for a previously enabled subscription', async () => {
    const pending = { ...follow, sourceStatus: 'completed', availableChapters: 1 };
    repo.due.mockResolvedValue([pending]);
    await worker.schedule();
    expect(repo.enqueue).toHaveBeenCalledWith(pending, 'automatic');
  });
  it('disables automatic follow when its library becomes read-only', async () => {
    repo.due.mockResolvedValue([follow]);
    books.verifyFileAccess.mockResolvedValue({ id: 20, bookId: 10, libraryId: 7, readOnly: true, format: 'epub' });
    await worker.schedule();
    expect(repo.enqueue).not.toHaveBeenCalled();
    expect(repo.rescheduleDue).toHaveBeenCalledWith(follow, 'disable');
  });
  it('refuses an already queued update before downloading or writing a read-only book', async () => {
    repo.claim.mockResolvedValue({ ...job, operation: 'update' });
    books.verifyFileAccess.mockResolvedValue({ id: 20, bookId: 10, libraryId: 7, readOnly: true, format: 'epub' });
    await run();
    expect(tomato.withDownload).not.toHaveBeenCalled();
    expect(commits.replace).not.toHaveBeenCalled();
    expect(repo.finish).toHaveBeenCalledWith(3, expect.any(String), 'failed', expect.any(String));
  });
});
