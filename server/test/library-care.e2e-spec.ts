import { mkdir, mkdtemp, writeFile, copyFile, rename, rm, symlink, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { expect, test, vi } from 'vitest';
import { Permission, type LibraryCarePage } from '@bookorbit/types';
import { bookFiles, bookFollows, bookMetadata, books, libraryFolders, readingProgress, tags, userContentFilterTags } from '../src/db/schema';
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
  'refuses nested libraries and retargeted roots before returning private disk names, including resumed checks',
  { timeout: 120000 },
  async ({ onTestFinished }) => {
    const browse = await mkdtemp(join(tmpdir(), 'care-browse-'));
    vi.stubEnv('LIBRARY_BROWSE_ROOT', browse);
    onTestFinished(async () => {
      vi.unstubAllEnvs();
      await rm(browse, { recursive: true, force: true });
    });
    const ctx = await createReaderStateIsolationE2EContext();
    onTestFinished(() => closeReaderStateIsolationE2EContext(ctx));
    const parent = await createLibraryWithFolder(ctx);
    const child = await createLibraryWithFolder(ctx);
    const user = await createUserAndLogin(ctx, { permissions: [Permission.ManageLibraries] });
    await grantLibraryAccess(ctx, user.userId, parent.libraryId, 'editor');
    const root = join(browse, 'shelf');
    const other = join(browse, 'shelf-private');
    const alias = join(browse, 'alias');
    await mkdir(root);
    await mkdir(other);
    const assign = (folderId: number, path: string) => ctx.db.update(libraryFolders).set({ path }).where(eq(libraryFolders.id, folderId));
    await assign(parent.libraryFolderId, root);
    await assign(child.libraryFolderId, other);
    for (let i = 0; i < 130; i++) await writeFile(join(root, i + '.epub'), 'sample');
    const check = (cursor = '') =>
      ctx.app.inject({
        method: 'GET',
        url: '/api/v1/library-care/' + parent.libraryId + '?scope=disk' + (cursor ? '&cursor=' + cursor : ''),
        headers: authHeader(user.accessToken),
      });
    const blocked = async (cursor = '') => {
      const response = await check(cursor);
      expect(response.body).not.toContain('private-title');
      expect(response.statusCode).toBe(403);
    };
    const first = await check();
    expect(first.statusCode, first.body).toBe(200);
    const cursor = first.json<LibraryCarePage>().nextCursor;
    expect(cursor).toBeTruthy();
    const nested = join(root, 'nested');
    await mkdir(nested);
    const privateFile = join(nested, 'private-title.epub');
    await writeFile(privateFile, 'private');
    await assign(child.libraryFolderId, nested);
    const [book] = await ctx.db
      .insert(books)
      .values({ libraryId: child.libraryId, libraryFolderId: child.libraryFolderId, folderPath: nested, status: 'present' })
      .returning();
    await ctx.db
      .insert(bookFiles)
      .values({ bookId: book.id, libraryFolderId: child.libraryFolderId, absolutePath: privateFile, format: 'epub', ino: 5n });
    await blocked(cursor!);
    await blocked();
    await symlink(root, alias);
    await assign(child.libraryFolderId, join(alias, 'nested'));
    await blocked();
    await assign(child.libraryFolderId, other);
    expect((await check(cursor!)).statusCode).toBe(409);
    const stale = await check();
    expect(stale.body).not.toContain('private-title');
    if (stale.statusCode === 200) await blocked(stale.json<LibraryCarePage>().nextCursor!);
    else expect(stale.statusCode).toBe(403);
    await unlink(privateFile);
    await rename(root, join(browse, 'original'));
    await symlink(join(browse, 'original'), root);
    await blocked();
    await assign(parent.libraryFolderId, parent.folderPath);
    await blocked();
  },
);

test('requires splitting mixed media before correcting either folder, even across file pages', { timeout: 120000 }, async ({ onTestFinished }) => {
  const ctx = await createReaderStateIsolationE2EContext();
  onTestFinished(() => closeReaderStateIsolationE2EContext(ctx));
  const src = await createLibraryWithFolder(ctx);
  const audio = join(src.folderPath, 'audiobook');
  const ebook = join(src.folderPath, 'ebook');
  await mkdir(audio);
  await mkdir(ebook);
  await ctx.db.update(libraryFolders).set({ path: audio }).where(eq(libraryFolders.id, src.libraryFolderId));
  const [target] = await ctx.db.insert(libraryFolders).values({ libraryId: src.libraryId, path: ebook }).returning();
  const create = async (path: string, folderId: number, formats: string[]) => {
    const [book] = await ctx.db
      .insert(books)
      .values({ libraryId: src.libraryId, libraryFolderId: folderId, folderPath: path, status: 'present' })
      .returning();
    const files: (typeof bookFiles.$inferInsert)[] = [];
    for (const [index, format] of formats.entries()) {
      const relPath = 'part' + index + '.' + format;
      const absolutePath = join(path, relPath);
      if (format === 'epub') await writeBook(absolutePath, catalog(1));
      else await writeFile(absolutePath, 'audio');
      files.push({ bookId: book.id, libraryFolderId: folderId, format, relPath, absolutePath, ino: BigInt(index + 1) });
    }
    await ctx.db.insert(bookFiles).values(files);
    return book.id;
  };
  const audioId = await create(audio, src.libraryFolderId, ['epub', ...Array<string>(19).fill('pdf'), 'm4b']);
  const ebookId = await create(ebook, target.id, ['m4b', 'epub']);
  const read = async (cursor = '') => {
    const url = '/api/v1/library-care/' + src.libraryId + '?scope=files' + (cursor ? '&cursor=' + cursor : '');
    const response = await ctx.app.inject({ method: 'GET', url, headers: authHeader(ctx.adminToken) });
    expect(response.statusCode, response.body).toBe(200);
    return response.json<LibraryCarePage>();
  };
  const one = await read();
  expect(one.checked).toBe(20);
  const two = await read(one.nextCursor!);
  expect(one.items[0]).toMatchObject({ bookId: audioId, issues: ['mixedMedia'] });
  expect(two.items[0]).toMatchObject({ bookId: ebookId, issues: ['mixedMedia'] });
  for (const row of [...one.items, ...two.items]) {
    expect(row.issues).not.toContain('misplaced');
    expect(row).not.toHaveProperty('suggestedFolderId');
  }
  await ctx.db
    .update(bookFiles)
    .set({ role: 'supplement' })
    .where(eq(bookFiles.absolutePath, join(audio, 'part20.m4b')));
  expect((await read()).items[0]).toMatchObject({ bookId: audioId, issues: ['misplaced'], suggestedFolderId: target.id });
});

test(
  'scopes checks, previews and returns misplaced files without replacing books or reading positions',
  { timeout: 120000 },
  async ({ onTestFinished }) => {
    const ctx = await createReaderStateIsolationE2EContext({ realMetadata: true });
    onTestFinished(() => closeReaderStateIsolationE2EContext(ctx));
    const src = await createLibraryWithFolder(ctx);
    const audio = join(src.folderPath, 'audiobook');
    const ebook = join(src.folderPath, 'ebook');
    await mkdir(audio);
    await mkdir(ebook);
    await ctx.db.update(libraryFolders).set({ path: audio }).where(eq(libraryFolders.id, src.libraryFolderId));
    const [target] = await ctx.db.insert(libraryFolders).values({ libraryId: src.libraryId, path: ebook }).returning();
    const first = join(audio, 'first.epub');
    await writeBook(first, catalog(2));
    const missing = join(audio, 'missing.epub');
    await writeBook(missing, catalog(3));
    await copyFile(missing, join(audio, 'copy.epub'));
    await writeFile(join(audio, 'invalid.epub'), 'corrupt');
    await triggerAndWaitForLibraryScan(ctx, src.libraryId);
    const { bookId, bookFileId } = await locateBookByAbsolutePath(ctx, first);
    await unlink(missing);
    const user = await createUserAndLogin(ctx, { permissions: [Permission.ManageLibraries, Permission.LibraryEditMetadata] });
    const url = '/api/v1/library-care/' + src.libraryId + '?scope=';
    const get = (scope: string, token = user.accessToken) => ctx.app.inject({ method: 'GET', url: url + scope, headers: authHeader(token) });
    const page = async (scope: string, token = user.accessToken) => {
      const res = await get(scope, token);
      expect(res.statusCode, res.body).toBe(200);
      return res.json<LibraryCarePage>();
    };
    expect((await get('files')).statusCode).toBe(403);
    await grantLibraryAccess(ctx, user.userId, src.libraryId, 'editor');
    const reader = await createUserAndLogin(ctx, { permissions: [Permission.LibraryEditMetadata] });
    await grantLibraryAccess(ctx, reader.userId, src.libraryId, 'editor');
    expect((await get('files', reader.accessToken)).statusCode).toBe(403);
    expect((await get('files&cursor=abc')).statusCode).toBe(400);
    expect((await get('disk&path=/tmp')).statusCode).toBe(400);
    await ctx.db.update(bookMetadata).set({ seriesName: 'Without relation', pageCount: 1 }).where(eq(bookMetadata.bookId, bookId));
    await ctx.db.insert(readingProgress).values({ bookFileId, userId: user.userId, percentage: 50, pageNumber: 2, cfi: 'point' });
    await ctx.db
      .insert(bookFollows)
      .values({ userId: user.userId, bookId, fileId: bookFileId, provider: 'fanqie', sourceBookId: '7712345678901234567', reviewReason: 'changed' });
    const byId = (data: LibraryCarePage) => data.items.find((item) => item.bookId === bookId)!;
    expect(byId(await page('books')).issues).toEqual(expect.arrayContaining(['series', 'follow']));
    expect(byId(await page('books', ctx.adminToken)).issues).not.toContain('follow');
    const files = await page('files');
    expect(byId(files)).toMatchObject({ suggestedFolderId: target.id, issues: expect.arrayContaining(['misplaced', 'progress']) });
    expect(byId(await page('files', ctx.adminToken)).issues).not.toContain('progress');
    expect(files.items.flatMap((item) => item.issues)).toEqual(expect.arrayContaining(['epub', 'missing', 'duplicate']));
    const shadow = await createUserAndLogin(ctx, { permissions: [Permission.ManageLibraries] });
    await grantLibraryAccess(ctx, shadow.userId, src.libraryId, 'editor');
    const [tag] = await ctx.db
      .insert(tags)
      .values({ name: 'hidden-' + src.libraryId })
      .returning();
    await ctx.db.insert(userContentFilterTags).values({ userId: shadow.userId, tagId: tag.id, filterType: 'include' });
    expect((await page('files', shadow.accessToken)).items).toEqual([]);
    expect((await get('disk', shadow.accessToken)).statusCode).toBe(403);
    const outside = join(src.folderPath, 'other.epub');
    await writeBook(outside, catalog(1));
    await symlink(outside, join(audio, 'link.epub'));
    for (const name of ['@eaDir', '#recycle']) {
      await mkdir(join(audio, name));
      await writeFile(join(audio, name, 'ignore.epub'), 'file');
    }
    for (let i = 0; i < 135; i++) await writeFile(join(ebook, 'found' + i + '.epub'), 'file');
    const one = await page('disk');
    expect(one.checked).toBe(128);
    expect((await get('disk&cursor=' + one.nextCursor, ctx.adminToken)).statusCode).toBe(409);
    const two = await page('disk&cursor=' + one.nextCursor);
    expect([...one.items, ...two.items]).toHaveLength(135);
    expect(two.nextCursor).toBeNull();
    expect((await get('disk&cursor=' + one.nextCursor)).statusCode).toBe(409);
    const move = async (folderId: number) => {
      const payload = { selection: { bookIds: [bookId] }, targetLibraryId: src.libraryId, targetFolderId: folderId };
      const preview = await ctx.app.inject({ method: 'POST', url: '/api/v1/books/move/preview', headers: authHeader(user.accessToken), payload });
      expect(preview.statusCode, preview.body).toBe(201);
      expect(preview.json().readyCount, preview.body).toBe(1);
      const run = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/books/move',
        headers: authHeader(user.accessToken),
        payload: { ...payload, collisionPolicy: 'skip' },
      });
      expect(run.body).toContain('"succeeded":1');
      const [file] = await ctx.db.select().from(bookFiles).where(eq(bookFiles.id, bookFileId));
      expect(file).toMatchObject({ bookId, libraryFolderId: folderId });
      expect((await ctx.db.select().from(readingProgress).where(eq(readingProgress.bookFileId, bookFileId)))[0]).toMatchObject({
        percentage: 50,
        cfi: 'point',
      });
    };
    await move(target.id);
    const history = await page('moves');
    expect(byId(history)).toMatchObject({ suggestedFolderId: src.libraryFolderId, previousLibraryId: src.libraryId });
    expect((await page('moves', ctx.adminToken)).items).toHaveLength(0);
    await move(byId(history).suggestedFolderId!);
    const restored = await page('moves');
    expect(restored.items).toHaveLength(2);
    expect(restored.items[1]).not.toHaveProperty('suggestedFolderId');
    await ctx.db.insert(books).values(
      Array.from({ length: 80 }, (_, i) => ({
        libraryId: src.libraryId,
        libraryFolderId: src.libraryFolderId,
        folderPath: join(audio, 'unlinked' + i),
        status: 'missing',
      })),
    );
    const firstPage = await page('books');
    const secondPage = await page('books&cursor=' + firstPage.nextCursor);
    expect(firstPage.checked).toBe(40);
    expect(secondPage.checked).toBe(40);
    expect(secondPage.items.every((book) => book.bookId! > Number(firstPage.nextCursor))).toBe(true);
  },
);
