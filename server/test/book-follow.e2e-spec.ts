import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { test, expect, vi } from 'vitest';
import { Permission, type BookFollowResponse } from '@bookorbit/types';
import { bookImportIdentities, bookFollows } from '../src/db/schema';
import { FanqieFollowCatalog } from '../src/modules/book-source/fanqie-follow-catalog';
import { TomatoRuntimeService } from '../src/modules/book-source/tomato-runtime.service';
import { DownloadSourcePolicy } from '../src/modules/book-source/download-source-policy.service';
import { BookFollowWorker } from '../src/modules/book-source/book-follow-worker.service';
import { establishFollowBaseline } from '../src/modules/book-source/book-follow-epub';
import { catalog, writeBook } from './e2e/follow-fixture';
import {
  authHeader,
  closeReaderStateIsolationE2EContext,
  createLibraryWithFolder,
  createReaderStateIsolationE2EContext,
  createUserAndLogin,
  grantLibraryAccess,
  locateBookByAbsolutePath,
  triggerAndWaitForLibraryScan,
} from './e2e/reader-state-isolation/reader-state-isolation-harness';

test(
  'scheduled checks survive a missing status, append once for two readers and stop only when caught up',
  { timeout: 120000 },
  async ({ onTestFinished }) => {
    const ctx = await createReaderStateIsolationE2EContext({ realMetadata: true });
    onTestFinished(async () => {
      await closeReaderStateIsolationE2EContext(ctx);
      vi.restoreAllMocks();
    });
    const library = await createLibraryWithFolder(ctx);
    const editor = await createUserAndLogin(ctx, {
      permissions: [Permission.LibraryUpload, Permission.BookRequestAccess, Permission.BookRequestSelfFulfill, Permission.LibraryEditMetadata],
    });
    await grantLibraryAccess(ctx, editor.userId, library.libraryId, 'editor');
    const original = catalog(1);
    const path = join(library.folderPath, 'series.epub');
    await writeBook(path, original);
    const [first] = await establishFollowBaseline(path, original);
    await triggerAndWaitForLibraryScan(ctx, library.libraryId);
    const { bookId, bookFileId: fileId } = await locateBookByAbsolutePath(ctx, path);
    await ctx.db.insert(bookImportIdentities).values({ bookId, provider: 'fanqie', providerBookId: original.sourceBookId });
    const url = '/api/v1/books/' + bookId + '/follow';
    const worker = ctx.app.get(BookFollowWorker);
    vi.spyOn(ctx.app.get(DownloadSourcePolicy), 'enabled').mockResolvedValue(true);
    const fetch = vi.spyOn(ctx.app.get(FanqieFollowCatalog), 'fetch').mockResolvedValue(original);
    const incoming = join(ctx.fixture.booksPath, 'reference.epub');
    const download = vi
      .spyOn(ctx.app.get(TomatoRuntimeService), 'download')
      .mockImplementation(async () => ({ title: original.title, content: await readFile(incoming) }));
    async function settings(token: string, autoEnabled: boolean) {
      const result = await ctx.app.inject({
        method: 'PUT',
        url,
        headers: authHeader(token),
        payload: { sourceBookId: original.sourceBookId, fileId, autoEnabled, statusOverride: null },
      });
      expect(result.statusCode, result.body).toBe(200);
    }
    async function read(token: string) {
      const response = await ctx.app.inject({ method: 'GET', url, headers: authHeader(token) });
      expect(response.statusCode).toBe(200);
      return response.json<BookFollowResponse>();
    }
    async function settle(token: string, expected: string) {
      await vi.waitFor(
        async () => {
          await worker.tick();
          const { job } = await read(token);
          expect(job, job?.error ?? 'no job').toMatchObject({ status: expected });
        },
        { timeout: 10000, interval: 100 },
      );
      return (await read(token)).follow!;
    }
    const tokens = [ctx.adminToken, editor.accessToken];
    for (const token of tokens) {
      await settings(token, false);
      const queued = await ctx.app.inject({ method: 'POST', url: url + '/jobs', headers: authHeader(token), payload: { operation: 'check' } });
      expect(queued.statusCode, queued.body).toBe(202);
      expect(await settle(token, 'completed')).toMatchObject({ chapterCount: 1, autoEnabled: false });
    }
    fetch.mockResolvedValue({ ...original, status: 'unknown', statusEvidence: null });
    await settings(ctx.adminToken, true);
    await worker.schedule();
    const pending = await settle(ctx.adminToken, 'failed');
    expect(pending).toMatchObject({ sourceStatus: 'ongoing', autoEnabled: true, chapterCount: 1 });
    expect(pending.nextCheckAt).toBeTruthy();
    expect(download).not.toHaveBeenCalled();
    const final = catalog(3, true);
    await writeBook(incoming, final);
    fetch.mockResolvedValue(final);
    await ctx.db
      .update(bookFollows)
      .set({ nextCheckAt: new Date(0) })
      .where(eq(bookFollows.id, pending.id));
    await worker.schedule();
    expect(await settle(ctx.adminToken, 'completed')).toMatchObject({
      sourceStatus: 'completed',
      autoEnabled: false,
      nextCheckAt: null,
      chapterCount: 3,
      availableChapters: 0,
      reviewReason: null,
    });
    const hash = async () =>
      createHash('sha256')
        .update(await readFile(path))
        .digest('hex');
    const applied = await hash();
    expect((await read(editor.accessToken)).follow?.chapterCount).toBe(1);
    await settings(editor.accessToken, true);
    await worker.schedule();
    expect(await settle(editor.accessToken, 'completed')).toMatchObject({ chapterCount: 3, autoEnabled: false, reviewReason: null });
    expect(download).toHaveBeenCalledTimes(1);
    expect(await hash()).toBe(applied);
    expect(await locateBookByAbsolutePath(ctx, path)).toMatchObject({ bookId, bookFileId: fileId });
    const mapped = await establishFollowBaseline(path, final);
    expect(mapped).toHaveLength(3);
    expect(mapped[0]).toEqual(first);
  },
);
