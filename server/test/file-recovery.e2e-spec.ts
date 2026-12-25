import { join } from 'node:path';
import { readFile, writeFile, unlink, symlink } from 'node:fs/promises';
import { eq } from 'drizzle-orm';
import { type RecoveryItem } from '@bookorbit/types';
import { expect, test } from 'vitest';
import { bookFiles, fileRecoveryCopies } from '../src/db/schema';
import { RecoveryArchiveService } from '../src/modules/file-recovery/recovery-archive.service';
import { fullFileSha256 } from '../src/common/utils/full-file-sha256.utils';
import { catalog, writeBook } from './e2e/follow-fixture';
import {
  authHeader,
  closeReaderStateIsolationE2EContext,
  createLibraryWithFolder,
  createReaderStateIsolationE2EContext,
  createUserAndLogin,
  locateBookByAbsolutePath,
  triggerAndWaitForLibraryScan,
} from './e2e/reader-state-isolation/reader-state-isolation-harness';

test(
  'retains only opted-in originals, undoes a verified TOC edit, protects another user and never overwrites a new file',
  { timeout: 120000 },
  async ({ onTestFinished }) => {
    const ctx = await createReaderStateIsolationE2EContext({ realMetadata: true });
    onTestFinished(() => closeReaderStateIsolationE2EContext(ctx));
    const { libraryId, folderPath } = await createLibraryWithFolder(ctx);
    const path = join(folderPath, 'test.epub');
    await writeBook(path, catalog(4));
    const bytes = await readFile(path);
    await triggerAndWaitForLibraryScan(ctx, libraryId);
    const { bookId, bookFileId } = await locateBookByAbsolutePath(ctx, path);
    const archive = ctx.app.get(RecoveryArchiveService);
    const headers = authHeader(ctx.adminToken);
    const base = '/api/v1/maintenance/recovery';
    const get = (suffix = '', token = ctx.adminToken) => ctx.app.inject({ method: 'GET', url: base + suffix, headers: authHeader(token) });
    const set = (enabled: boolean) => ctx.app.inject({ method: 'PUT', url: base + '/preferences', headers, payload: { enabled } });
    const restore = (id: string, token = ctx.adminToken) =>
      ctx.app.inject({ method: 'POST', url: base + '/' + id + '/restore', headers: authHeader(token) });
    const user = await createUserAndLogin(ctx);
    const other = await createUserAndLogin(ctx, { isSuperuser: true });
    expect((await get('', user.accessToken)).statusCode).toBe(403);
    expect((await get('?before=-1')).statusCode).toBe(400);
    await set(false);
    const items = async () => (await get()).json().items as RecoveryItem[];
    const latest = async () => (await items()).find((i) => i.bookId === bookId);
    await archive.save(other.userId, 'delete', [path]);
    expect((await get('', other.accessToken)).json()).toEqual({ enabled: false, items: [], next: null });
    expect(await latest()).toBeUndefined();
    expect((await set(true)).json()).toEqual({ enabled: true });
    const edited = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/books/' + bookId + '/files/' + bookFileId + '/toc/organize',
      headers,
      payload: {
        expectedSha256: await fullFileSha256(path),
        groups: [
          { index: 0, label: '第一卷' },
          { index: 2, label: '第二卷' },
        ],
      },
    });
    expect(edited.statusCode, edited.body).toBe(200);
    const toc = (await latest())!;
    expect(toc.action).toBe('toc');
    const grouped = await readFile(path);
    expect(grouped).not.toEqual(bytes);
    await writeFile(path, 'modified');
    expect((await get('/' + toc.id + '/preview')).json().reason).toBe('changed');
    expect((await restore(toc.id)).statusCode).toBe(409);
    await writeFile(path, grouped);
    expect((await get('/' + toc.id + '/preview')).json()).toMatchObject({ allowed: true, relativePath: 'test.epub' });
    const undo = await restore(toc.id);
    expect(undo.statusCode, undo.body).toBe(200);
    expect(await readFile(path)).toEqual(bytes);
    expect((await locateBookByAbsolutePath(ctx, path)).bookFileId).toBe(bookFileId);
    const [retained] = await ctx.db.select().from(fileRecoveryCopies).where(eq(fileRecoveryCopies.id, toc.id));
    await archive.save(retained.userId, 'delete', [path]);
    const partial = (await latest())!;
    await unlink(path);
    const [record] = await ctx.db.select().from(bookFiles).where(eq(bookFiles.id, bookFileId));
    await ctx.db
      .update(bookFiles)
      .set({ fileHash: '0'.repeat(32) })
      .where(eq(bookFiles.id, bookFileId));
    expect((await restore(partial.id)).statusCode).toBe(409);
    await ctx.db.update(bookFiles).set({ fileHash: record.fileHash }).where(eq(bookFiles.id, bookFileId));
    expect((await restore(partial.id)).statusCode).toBe(200);
    expect(await readFile(path)).toEqual(bytes);
    expect((await locateBookByAbsolutePath(ctx, path)).bookFileId).toBe(bookFileId);
    const deleted = await ctx.app.inject({ method: 'DELETE', url: '/api/v1/books', headers, payload: { bookIds: [bookId] } });
    expect(deleted.statusCode, deleted.body).toBe(204);
    await set(false);
    const copy = (await latest())!;
    expect(copy.action).toBe('delete');
    expect((await get('/' + copy.id + '/preview', other.accessToken)).statusCode).toBe(404);
    expect((await restore(copy.id, user.accessToken)).statusCode).toBe(403);
    expect((await restore(copy.id, other.accessToken)).statusCode).toBe(404);
    await symlink(archive.path(copy.id), path);
    expect((await restore(copy.id)).statusCode).toBe(403);
    await unlink(path);
    await writeFile(path, 'existing');
    expect((await restore(copy.id)).statusCode).toBe(409);
    expect(await readFile(path, 'utf8')).toBe('existing');
    await unlink(path);
    expect((await get('/' + copy.id + '/preview')).json().allowed).toBe(true);
    const results = await Promise.all([restore(copy.id), restore(copy.id)]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect(await readFile(path)).toEqual(bytes);
    expect((await get('/' + copy.id + '/preview')).json().reason).toBe('already-restored');
    await ctx.db
      .update(fileRecoveryCopies)
      .set({ expiresAt: new Date(0) })
      .where(eq(fileRecoveryCopies.bookId, bookId));
    await archive.expire();
    expect((await get('/' + copy.id + '/preview')).statusCode).toBe(404);
    await expect(readFile(archive.path(copy.id))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(path)).toEqual(bytes);
  },
);
