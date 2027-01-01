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
import { AuthService } from '../src/modules/auth/auth.service';
import { BookFollowService } from '../src/modules/book-source/book-follow.service';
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
    const primary = await createUserAndLogin(ctx, {
      permissions: [Permission.LibraryUpload, Permission.BookRequestAccess, Permission.BookRequestSelfFulfill, Permission.LibraryEditMetadata],
    });
    await grantLibraryAccess(ctx, primary.userId, library.libraryId, 'editor');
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
    const withDownload = vi
      .spyOn(ctx.app.get(TomatoRuntimeService), 'withDownload')
      .mockImplementation((_id, _signal, _progress, useFile) => useFile(incoming, original.title));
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
    const actor = await ctx.app.get(AuthService).findActingUser(primary.userId);
    fetch.mockRejectedValueOnce(new Error('番茄目录请求失败 (HTTP 445)'));
    await ctx.app.get(BookFollowService).afterImport(bookId, original.sourceBookId, actor!, true);
    const interrupted = await settle(primary.accessToken, 'failed');
    expect(interrupted).toMatchObject({ chapterCount: 0, autoEnabled: false, activateAfterCheck: true });
    expect(new Date(interrupted.nextCheckAt!).getTime() - Date.now()).toBeGreaterThan(14 * 60000);
    expect(new Date(interrupted.nextCheckAt!).getTime() - Date.now()).toBeLessThanOrEqual(15 * 60000);
    await ctx.db
      .update(bookFollows)
      .set({ nextCheckAt: new Date(0) })
      .where(eq(bookFollows.id, interrupted.id));
    await worker.schedule();
    expect(await settle(primary.accessToken, 'completed')).toMatchObject({ chapterCount: 1, autoEnabled: true, activateAfterCheck: false });
    expect(withDownload).not.toHaveBeenCalled();
    await settings(primary.accessToken, false);
    const center = '/api/v1/book-follows';
    const getCenter = (token: string, path = '') => ctx.app.inject({ method: 'GET', url: center + path, headers: authHeader(token) });
    const batch = (token: string, action: string, extra: object = {}) =>
      ctx.app.inject({ method: 'POST', url: center + '/batch', headers: authHeader(token), payload: { action, bookIds: [bookId], ...extra } });
    {
      const token = editor.accessToken;
      await settings(token, false);
      const queued = await ctx.app.inject({ method: 'POST', url: url + '/jobs', headers: authHeader(token), payload: { operation: 'check' } });
      expect(queued.statusCode, queued.body).toBe(202);
      expect(await settle(token, 'completed')).toMatchObject({ chapterCount: 1, autoEnabled: false });
    }
    const outsider = await createUserAndLogin(ctx, {
      permissions: [Permission.LibraryUpload, Permission.BookRequestAccess, Permission.BookRequestSelfFulfill, Permission.LibraryEditMetadata],
    });
    expect((await getCenter(outsider.accessToken)).json()).toMatchObject({ items: [], total: 0 });
    expect((await batch(outsider.accessToken, 'enable')).json()).toEqual([{ bookId, outcome: 'unavailable' }]);
    expect([403, 404]).toContain((await getCenter(outsider.accessToken, `/${bookId}/history`)).statusCode);
    expect((await batch(primary.accessToken, 'interval', { intervalHours: 0 })).statusCode).toBe(400);
    expect((await batch(primary.accessToken, 'check', { bookIds: [bookId, bookId] })).statusCode).toBe(400);
    expect((await batch(primary.accessToken, 'interval', { intervalHours: 3 })).json()).toEqual([{ bookId, outcome: 'accepted' }]);
    expect((await batch(primary.accessToken, 'enable')).json()).toEqual([{ bookId, outcome: 'accepted' }]);
    expect((await getCenter(primary.accessToken, '?filter=enabled&page=1')).json()).toMatchObject({
      total: 1,
      items: [{ bookId, intervalHours: 3, autoEnabled: true }],
    });
    expect((await getCenter(editor.accessToken)).json()).toMatchObject({ total: 1, items: [{ bookId, intervalHours: 6, autoEnabled: false }] });
    expect((await batch(primary.accessToken, 'pause')).json()).toEqual([{ bookId, outcome: 'accepted' }]);
    const accepted = (await batch(primary.accessToken, 'check')).json();
    expect(accepted).toEqual([{ bookId, outcome: 'accepted', jobId: expect.any(Number) }]);
    expect((await getCenter(primary.accessToken, '?filter=failed')).json()).toMatchObject({ items: [], activeJobIds: [accepted[0].jobId] });
    expect((await getCenter(editor.accessToken)).json().activeJobIds).toEqual([]);
    await settle(primary.accessToken, 'completed');
    expect((await getCenter(primary.accessToken, '?filter=failed')).json().activeJobIds).toEqual([]);
    fetch.mockResolvedValue(catalog(3));
    expect((await getCenter(primary.accessToken, `/${bookId}/compare`)).json()).toMatchObject({
      localCount: 1,
      sourceCount: 3,
      position: 2,
      rows: [{ state: 'same' }, { state: 'added' }, { state: 'added' }],
    });
    expect((await getCenter(primary.accessToken, `/${bookId}/update`)).statusCode).toBe(404);
    fetch.mockResolvedValue({ ...original, status: 'unknown', statusEvidence: null });
    await settings(primary.accessToken, true);
    await worker.schedule();
    const pending = await settle(primary.accessToken, 'failed');
    expect(pending).toMatchObject({ sourceStatus: 'ongoing', autoEnabled: true, chapterCount: 1 });
    expect(pending.nextCheckAt).toBeTruthy();
    expect(withDownload).not.toHaveBeenCalled();
    const final = catalog(3, true);
    await writeBook(incoming, final);
    fetch.mockResolvedValue(final);
    await ctx.db
      .update(bookFollows)
      .set({ nextCheckAt: new Date(0) })
      .where(eq(bookFollows.id, pending.id));
    await worker.schedule();
    expect(await settle(primary.accessToken, 'completed')).toMatchObject({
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
    expect((await getCenter(primary.accessToken, `/${bookId}/update`)).json()).toMatchObject({ bookId, fileId, href: '102.xhtml', title: '第2章' });
    const latest = (await getCenter(primary.accessToken, `/${bookId}/history`)).json()[0];
    expect(latest).toMatchObject({
      result: 'completed',
      chapterCountBefore: 1,
      chapterCountAfter: 3,
      firstAddedTitle: '第2章',
      durationMs: expect.any(Number),
    });
    expect((await getCenter(primary.accessToken, '?filter=completed')).json()).toMatchObject({
      total: 1,
      items: [{ bookId, update: { href: '102.xhtml' } }],
    });
    expect((await getCenter(editor.accessToken, `/${bookId}/update`)).statusCode).toBe(404);
    expect((await read(editor.accessToken)).follow?.chapterCount).toBe(1);
    const renamed = structuredClone(final);
    renamed.chapters[1]!.title = '第二章新标题';
    fetch.mockResolvedValue(renamed);
    await settings(editor.accessToken, true);
    await worker.schedule();
    expect(await settle(editor.accessToken, 'completed')).toMatchObject({ chapterCount: 3, autoEnabled: false, reviewReason: null });
    expect(withDownload).toHaveBeenCalledTimes(1);
    expect(await hash()).toBe(applied);
    expect(await locateBookByAbsolutePath(ctx, path)).toMatchObject({ bookId, bookFileId: fileId });
    const mapped = await establishFollowBaseline(path, final);
    expect(mapped).toHaveLength(3);
    expect(mapped[0]).toEqual(first);
    const changed = structuredClone(final);
    changed.chapters[1]!.id = '389';
    fetch.mockResolvedValue(changed);
    const another = await createUserAndLogin(ctx, {
      permissions: [Permission.LibraryUpload, Permission.BookRequestAccess, Permission.BookRequestSelfFulfill, Permission.LibraryEditMetadata],
    });
    await grantLibraryAccess(ctx, another.userId, library.libraryId, 'editor');
    await settings(another.accessToken, false);
    await batch(another.accessToken, 'check');
    expect(await settle(another.accessToken, 'needs-you')).toMatchObject({ chapterCount: 0, autoEnabled: false });
    expect(await hash()).toBe(applied);
    expect(withDownload).toHaveBeenCalledTimes(1);
  },
);
