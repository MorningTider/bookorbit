import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { expect, test, vi } from 'vitest';
import { Permission, type BookFollowResponse, type JobList, type JobView, type JobsSummary } from '@bookorbit/types';
import * as http from '../src/common/utils/safe-fetch';
import { bookFollows, bookImportIdentities } from '../src/db/schema';
import { BookFollowWorker } from '../src/modules/book-source/book-follow-worker.service';
import { establishFollowBaseline } from '../src/modules/book-source/book-follow-epub';
import { DownloadSourcePolicy } from '../src/modules/book-source/download-source-policy.service';
import { TomatoRuntimeService } from '../src/modules/book-source/tomato-runtime.service';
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

test('recovers a scheduled HTTP 445, appends 502 to 505 once and retires only the alert', { timeout: 120000 }, async ({ onTestFinished }) => {
  const ctx = await createReaderStateIsolationE2EContext({ realMetadata: true });
  onTestFinished(async () => {
    vi.restoreAllMocks();
    await closeReaderStateIsolationE2EContext(ctx);
  });
  const library = await createLibraryWithFolder(ctx);
  const reader = await createUserAndLogin(ctx, {
    permissions: [Permission.LibraryUpload, Permission.BookRequestAccess, Permission.BookRequestSelfFulfill, Permission.LibraryEditMetadata],
  });
  await grantLibraryAccess(ctx, reader.userId, library.libraryId, 'editor');
  const original = catalog(502);
  const fresh = catalog(505);
  const path = join(library.folderPath, 'serial.epub');
  const incoming = join(ctx.fixture.booksPath, 'incoming.epub');
  await writeBook(path, original);
  await writeBook(incoming, fresh);
  const hash = async () =>
    createHash('sha256')
      .update(await readFile(path))
      .digest('hex');
  const baselineSha256 = await hash();
  const chapters = await establishFollowBaseline(path, original);
  await triggerAndWaitForLibraryScan(ctx, library.libraryId);
  const { bookId, bookFileId: fileId } = await locateBookByAbsolutePath(ctx, path);
  const { sourceBookId } = original;
  await ctx.db.insert(bookImportIdentities).values({ bookId, provider: 'fanqie', providerBookId: sourceBookId });
  const worker = ctx.app.get(BookFollowWorker);
  vi.spyOn(ctx.app.get(DownloadSourcePolicy), 'enabled').mockResolvedValue(true);
  const withDownload = vi
    .spyOn(ctx.app.get(TomatoRuntimeService), 'withDownload')
    .mockImplementation((_id, _signal, _progress, useFile) => useFile(incoming, fresh.title));
  const page = {
    bookId: sourceBookId,
    bookName: fresh.title,
    hasFetchDirectory: true,
    chapterTotal: fresh.chapters.length,
    chapterListWithVolume: [
      fresh.chapters.map(({ id, title }) => ({
        itemId: id,
        title,
        needPay: 0,
        isChapterLock: false,
        isPaidPublication: false,
        isPaidStory: false,
      })),
    ],
  };
  const response = `<span class="info-label-yellow">连载中</span><script>window.__INITIAL_STATE__=${JSON.stringify({ page })};</script>`;
  const request = vi
    .spyOn(http, 'safeFetch')
    .mockResolvedValueOnce(new Response(null, { status: 445 }))
    .mockImplementation(() => Promise.resolve(new Response(response)));
  const [subscription] = await ctx.db
    .insert(bookFollows)
    .values({
      userId: reader.userId,
      bookId,
      fileId,
      provider: 'fanqie',
      sourceBookId,
      sourceStatus: 'ongoing',
      autoEnabled: true,
      nextCheckAt: new Date(0),
      chapters,
      baselineSha256,
    })
    .returning({ id: bookFollows.id });
  const get = async <T>(url: string) => {
    const result = await ctx.app.inject({ method: 'GET', url: '/api/v1/' + url, headers: authHeader(reader.accessToken) });
    expect(result.statusCode, result.body).toBe(200);
    return result.json<T>();
  };
  const jobs = (view: JobView) => get<JobList>(`jobs?type=book-follow&counts=1&view=${view}`);
  const summary = () => get<JobsSummary>('jobs/summary');
  const run = async (previousId: number, status: string) => {
    if (previousId)
      await ctx.db
        .update(bookFollows)
        .set({ nextCheckAt: new Date(0) })
        .where(eq(bookFollows.id, subscription!.id));
    await worker.schedule();
    return vi.waitFor(
      async () => {
        await worker.tick();
        const state = await get<BookFollowResponse>(`books/${bookId}/follow`);
        expect(state.job?.id).toBeGreaterThan(previousId);
        expect(state.job, state.job?.error ?? 'no follow job').toMatchObject({ status });
        return state;
      },
      { timeout: 30000, interval: 150 },
    );
  };

  const failed = await run(0, 'failed');
  expect(failed.follow).toMatchObject({ autoEnabled: true, chapterCount: 502 });
  const retryIn = Date.parse(failed.follow!.nextCheckAt!) - Date.now();
  expect(retryIn).toBeGreaterThan(14 * 60000);
  expect(retryIn).toBeLessThan(16 * 60000);
  expect(await hash()).toBe(baselineSha256);
  expect(withDownload).not.toHaveBeenCalled();
  const failure = { id: `book-follow:${failed.job!.id}`, status: 'failed', reason: 'fanqie-catalog-http', extra: { httpStatus: 445 } };
  const alert = await jobs('failed');
  expect(alert).toMatchObject({ counts: { failed: 1 }, items: [failure] });
  expect(alert.items[0]?.extra).toMatchObject({ nextFollowCheckAt: failed.follow!.nextCheckAt });
  expect(await summary()).toMatchObject({ failed: 1 });
  await worker.schedule();
  expect(request).toHaveBeenCalledTimes(1);

  const recovered = await run(failed.job!.id, 'completed');
  expect(recovered.follow).toMatchObject({ autoEnabled: true, chapterCount: 505, availableChapters: 0, reviewReason: null });
  expect(await jobs('failed')).toMatchObject({ counts: { failed: 0 }, items: [] });
  expect(await summary()).toMatchObject({ failed: 0 });
  const history = await jobs('history');
  expect(history.items).toMatchObject([{ status: 'completed' }, failure]);
  expect(history.items[1]?.extra).toEqual({ httpStatus: 445, followRecovered: true });
  expect(history.items[1]?.finishedAt).toBe(alert.items[0]?.finishedAt);
  const updated = await hash();
  expect(updated).not.toBe(baselineSha256);
  const mapped = await establishFollowBaseline(path, fresh);
  expect(mapped).toHaveLength(505);
  expect(mapped.slice(0, 502)).toEqual(chapters);

  await run(recovered.job!.id, 'completed');
  expect(withDownload).toHaveBeenCalledTimes(1);
  expect(await hash()).toBe(updated);
  expect((await jobs('failed')).items).toEqual([]);
  expect((await jobs('history')).items.filter((job) => job.status === 'failed')).toMatchObject([failure]);
});
