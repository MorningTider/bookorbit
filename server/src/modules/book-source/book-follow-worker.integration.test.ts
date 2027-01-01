import { createHash } from 'node:crypto';
import { copyFile, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Test } from '@nestjs/testing';
import type { FollowCatalog, FollowChapterSnapshot } from '@bookorbit/types';
import { expect, it, vi } from 'vitest';
import { catalog, writeBook } from '../../../test/e2e/follow-fixture';
import { storageConfig } from '../../config/config';
import { AuthService } from '../auth/auth.service';
import { BookService } from '../book/book.service';
import { ImportReviewService } from '../import-review/import-review.service';
import { JobChangesService } from '../jobs/job-changes.service';
import { MetadataService } from '../metadata/metadata.service';
import { ImportFileCommitService } from '../upload/import-file-commit.service';
import { establishFollowBaseline } from './book-follow-epub';
import { BookFollowWorker } from './book-follow-worker.service';
import { BookFollowRepository } from './book-follow.repository';
import { BookSerializationService } from './book-serialization.service';
import { DownloadSourcePolicy } from './download-source-policy.service';
import { FanqieFollowCatalog } from './fanqie-follow-catalog';
import { TomatoRuntimeService } from './tomato-runtime.service';

it('keeps a subscription across a moving catalog and stops only after committing the final chapters', async ({ onTestFinished }) => {
  const root = await mkdtemp(join(tmpdir(), 'auto-follow-'));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const path = join(root, 'library.epub');
  const incoming = join(root, 'download.epub');
  const backup = join(root, 'follow-backups', '10-20', 'previous.epub');
  const digest = async () =>
    createHash('sha256')
      .update(await readFile(path))
      .digest('hex');
  const initial = catalog(1);
  await writeBook(path, initial);
  const original = await readFile(path);
  const [firstChapter] = await establishFollowBaseline(path, initial);
  const follow = {
    id: 2,
    bookId: 10,
    userId: 1,
    fileId: 20,
    sourceBookId: initial.sourceBookId,
    sourceStatus: initial.status,
    statusOverride: null,
    autoEnabled: true,
    chapters: [] as FollowChapterSnapshot[],
    baselineSha256: await digest(),
    availableChapters: 0,
  };
  const claim = vi.fn();
  let jobId = 0;
  const enqueue = vi.fn((_follow: typeof follow, operation: string) => {
    const job = { id: ++jobId, followId: follow.id, bookId: follow.bookId, userId: follow.userId, operation, cancelRequested: false };
    claim.mockResolvedValueOnce(job);
    return job;
  });
  const finish = vi.fn((_id: number, _worker: string, status: string, _message?: string, values?: Partial<typeof follow>) => {
    if (status === 'completed' && values) Object.assign(follow, values);
  });
  const repo = {
    candidates: () => [{ sourceBookId: initial.sourceBookId }],
    claim,
    enqueue,
    finish,
    due: () => (follow.autoEnabled ? [follow] : []),
    target: () => structuredClone(follow),
    patch: (_id: number, _userId: number, changes: Partial<typeof follow>) => Object.assign(follow, changes),
    progress: vi.fn(),
    heartbeat: () => ({ cancelRequested: false }),
    beginCommit: vi.fn(() => true),
  };
  const fetch = vi.fn();
  const withDownload = vi.fn<TomatoRuntimeService['withDownload']>((_id, _signal, _progress, useFile) => useFile(incoming, initial.title));
  const rememberAlias = vi.fn();
  const replace = vi.fn(async (input: { incoming: string; expectedSha256: string }) => {
    expect(input.expectedSha256).toBe(await digest());
    await copyFile(input.incoming, path);
  });
  const applied = vi.fn();
  const synchronizeSerializationTags = vi.fn();
  const module = await Test.createTestingModule({
    providers: [
      BookFollowWorker,
      { provide: BookFollowRepository, useValue: repo },
      { provide: AuthService, useValue: { findActingUser: () => ({ id: 1, active: true, isSuperuser: true }) } },
      {
        provide: BookService,
        useValue: {
          verifyBookAccess: vi.fn(),
          verifyFileAccess: () => ({ id: 20, bookId: 10, libraryId: 7, readOnly: false, format: 'epub', absolutePath: path }),
        },
      },
      { provide: MetadataService, useValue: { synchronizeSerializationTags } },
      { provide: ImportReviewService, useValue: { fileVersion: async () => ({ sha256: await digest() }) } },
      { provide: ImportFileCommitService, useValue: { replace } },
      { provide: JobChangesService, useValue: { notify: vi.fn() } },
      { provide: DownloadSourcePolicy, useValue: { assertEnabled: vi.fn() } },
      { provide: FanqieFollowCatalog, useValue: { fetch } },
      { provide: TomatoRuntimeService, useValue: { withDownload } },
      {
        provide: BookSerializationService,
        useValue: { observe: vi.fn(), rememberAlias, applied, verifiedChapters: vi.fn().mockResolvedValue(null) },
      },
      { provide: storageConfig.KEY, useValue: { appDataPath: root } },
    ],
  }).compile();
  onTestFinished(() => module.close());
  const worker = module.get(BookFollowWorker);
  async function run(before: FollowCatalog, after = before) {
    await writeBook(incoming, before);
    fetch.mockResolvedValueOnce(before).mockResolvedValue(after);
    finish.mockClear();
    await worker.schedule();
    await worker.tick();
    await worker['active']?.promise;
    expect(enqueue).toHaveBeenLastCalledWith(expect.objectContaining({ id: follow.id }), 'automatic');
    expect(finish).toHaveBeenCalledTimes(1);
    expect(await readdir(join(root, 'follow-staging'))).toEqual([]);
    return finish.mock.lastCall?.[2];
  }

  const two = catalog(2);
  expect(await run({ ...two, title: '书源新书名' }), finish.mock.lastCall?.[3]).toBe('completed');
  expect(rememberAlias).toHaveBeenCalledWith(10, 20, initial.sourceBookId, initial.title);
  expect(withDownload).toHaveBeenCalledTimes(1);
  expect(await readFile(backup)).toEqual(original);
  expect(follow.chapters[0]).toEqual(firstChapter);
  expect(follow.chapters).toEqual(await establishFollowBaseline(path, two));
  expect(follow.baselineSha256).toBe(await digest());
  const firstUpdate = await readFile(path);
  const firstMapping = follow.chapters;
  expect(await run(two)).toBe('completed');
  expect(withDownload).toHaveBeenCalledTimes(1);

  const final = catalog(4, true);
  expect(await run(catalog(3), final)).toBe('failed');
  expect(follow.autoEnabled).toBe(true);
  expect(follow.chapters).toHaveLength(2);
  expect(await readFile(path)).toEqual(firstUpdate);
  expect(await readFile(backup)).toEqual(original);
  expect(replace).toHaveBeenCalledTimes(1);

  repo.beginCommit.mockReturnValueOnce(false);
  expect(await run(final)).toBe('cancelled');
  expect(await readFile(backup)).toEqual(original);
  expect(await readFile(path)).toEqual(firstUpdate);
  expect(await readdir(join(root, 'follow-backups', '10-20'))).toEqual(['previous.epub']);
  expect(replace).toHaveBeenCalledTimes(1);
  replace.mockRejectedValueOnce(new Error('replacement failed'));
  expect(await run(final)).toBe('needs-you');
  expect(finish.mock.lastCall?.[3]).toContain('写入结果未确认');
  expect(await readFile(backup)).toEqual(original);
  expect(await readFile(path)).toEqual(firstUpdate);
  const folder = join(root, 'follow-backups', '10-20');
  const staged = (await readdir(folder)).filter((name) => name.startsWith('pending-'));
  expect(staged).toHaveLength(1);
  expect(await readFile(join(folder, staged[0]!))).toEqual(firstUpdate);
  replace.mockImplementationOnce(async ({ incoming }) => {
    await copyFile(incoming, path);
    throw new Error('simulated interruption after rename');
  });
  expect(await run(final)).toBe('needs-you');
  expect(await readFile(backup)).toEqual(original);
  expect(await readFile(path)).not.toEqual(firstUpdate);
  expect(follow.chapters).toHaveLength(2);
  expect(applied).toHaveBeenCalledTimes(1);
  const secondPending = (await readdir(folder)).find((name) => name.startsWith('pending-') && !staged.includes(name));
  expect(secondPending).toBeDefined();
  await copyFile(join(folder, secondPending!), path);
  expect(await readFile(path)).toEqual(firstUpdate);
  expect(await run(final)).toBe('completed');
  expect(await readFile(backup)).toEqual(firstUpdate);
  expect(follow.chapters).toEqual(await establishFollowBaseline(path, final));
  expect(follow.chapters.slice(0, 2)).toEqual(firstMapping);
  expect(follow).toMatchObject({
    sourceStatus: 'completed',
    availableChapters: 0,
    baselineSha256: await digest(),
    autoEnabled: false,
    nextCheckAt: null,
  });
  expect(synchronizeSerializationTags).toHaveBeenLastCalledWith(10, 'completed');
  expect(applied).toHaveBeenCalledTimes(2);
  expect(withDownload).toHaveBeenCalledTimes(6);
  expect(replace).toHaveBeenCalledTimes(4);
  expect(applied).toHaveBeenLastCalledWith(10, 20, await digest(), follow.chapters);
  await worker.schedule();
  expect(enqueue).toHaveBeenCalledTimes(7);
});
