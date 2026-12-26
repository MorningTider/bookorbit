import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { Permission } from '@bookorbit/types';
import * as schema from '../src/db/schema';
import { FanqieFollowCatalog } from '../src/modules/book-source/fanqie-follow-catalog';
import { DownloadSourcePolicy } from '../src/modules/book-source/download-source-policy.service';
import { catalog } from './e2e/follow-fixture';
import {
  authHeader,
  closeReaderStateIsolationE2EContext,
  createLibraryWithFolder,
  createReaderStateIsolationE2EContext,
  createUserAndLogin,
  grantLibraryAccess,
} from './e2e/reader-state-isolation/reader-state-isolation-harness';
test('accepts the public catalog contract and rejects users with only one acquisition permission', { timeout: 90000 }, async ({ onTestFinished }) => {
  const ctx = await createReaderStateIsolationE2EContext();
  onTestFinished(async () => {
    await closeReaderStateIsolationE2EContext(ctx);
    vi.restoreAllMocks();
  });
  const source = catalog(41);
  const fetch = vi.spyOn(ctx.app.get(FanqieFollowCatalog), 'fetch').mockResolvedValue(source);
  vi.spyOn(ctx.app.get(DownloadSourcePolicy), 'assertEnabled').mockResolvedValue(undefined);
  const get = (path: string, token = ctx.adminToken) =>
    ctx.app.inject({ method: 'GET', url: '/api/v1/book-sources/' + path, headers: authHeader(token) });
  const reader = await createUserAndLogin(ctx, { permissions: [Permission.LibraryUpload] });
  const url = 'fanqie/' + source.sourceBookId + '/catalog';
  expect((await get(url, reader.accessToken)).statusCode).toBe(403);
  expect((await get(url + '?offset=-1')).statusCode).toBe(400);
  expect((await get('fanqie/more?query=test&offset=50')).statusCode).toBe(400);
  expect(fetch).not.toHaveBeenCalled();
  const response = await get(url + '?offset=40');
  expect(response.statusCode, response.body).toBe(200);
  expect(response.json()).toMatchObject({
    total: 41,
    offset: 40,
    nextOffset: null,
    chapters: [{ id: '141', sampleUrl: 'https://fanqienovel.com/reader/141' }],
  });
});

test('limits old-title hints and upstream requests to visible books in an editable library', { timeout: 90000 }, async ({ onTestFinished }) => {
  const ctx = await createReaderStateIsolationE2EContext();
  onTestFinished(async () => {
    await closeReaderStateIsolationE2EContext(ctx);
    vi.restoreAllMocks();
  });
  const library = await createLibraryWithFolder(ctx);
  const permissions = [Permission.LibraryUpload, Permission.BookRequestAccess, Permission.BookRequestSelfFulfill];
  const editor = await createUserAndLogin(ctx, { permissions });
  const viewer = await createUserAndLogin(ctx, { permissions });
  await grantLibraryAccess(ctx, editor.userId, library.libraryId, 'editor');
  await grantLibraryAccess(ctx, viewer.userId, library.libraryId, 'viewer');
  const [tag] = await ctx.db.insert(schema.tags).values({ name: randomUUID() }).returning({ id: schema.tags.id });
  await ctx.db.insert(schema.userContentFilterTags).values({ userId: editor.userId, filterType: 'exclude', tagId: tag.id });

  const addBook = async (sourceBookId: string, alias: string, status = 'present') => {
    const folderPath = join(library.folderPath, sourceBookId);
    const [book] = await ctx.db
      .insert(schema.books)
      .values({ ...library, folderPath, status })
      .returning({ id: schema.books.id });
    const bookId = book.id;
    await ctx.db.insert(schema.bookMetadata).values({ bookId, title: '旧书名' });
    await ctx.db.insert(schema.bookImportIdentities).values({ bookId, provider: 'fanqie', providerBookId: sourceBookId });
    const [file] = await ctx.db
      .insert(schema.bookFiles)
      .values({ bookId, libraryFolderId: library.libraryFolderId, absolutePath: join(folderPath, 'book.epub'), ino: BigInt(bookId), format: 'epub' })
      .returning({ id: schema.bookFiles.id });
    await ctx.db.insert(schema.bookSerialization).values({
      fileId: file.id,
      bookId,
      provider: 'fanqie',
      sourceBookId,
      sourceTitle: '旧书名',
      aliases: [alias],
      fileHash: 'a'.repeat(64),
    });
    return bookId;
  };
  const hiddenId = '1234567890123451';
  const visibleId = '1234567890123454';
  const hiddenBookId = await addBook(hiddenId, '隐藏别名');
  await ctx.db.insert(schema.bookTags).values({ bookId: hiddenBookId, tagId: tag.id });
  await addBook('1234567890123452', '缺失别名', 'missing');
  await addBook('1234567890123453', '处理别名', 'processing');
  await addBook(visibleId, '可见别名');

  const fetch = vi
    .spyOn(ctx.app.get(FanqieFollowCatalog), 'fetch')
    .mockImplementation((sourceBookId) => Promise.resolve({ ...catalog(1), sourceBookId, title: '新书名' }));
  vi.spyOn(ctx.app.get(DownloadSourcePolicy), 'assertEnabled').mockResolvedValue(undefined);
  const lookup = (title: string, token = editor.accessToken) =>
    ctx.app.inject({
      method: 'GET',
      url: '/api/v1/book-sources/title-hints?libraryId=' + library.libraryId + '&title=' + encodeURIComponent(title),
      headers: authHeader(token),
    });
  expect((await lookup('旧书名', viewer.accessToken)).statusCode).toBe(403);
  expect((await lookup('隐藏别名')).json()).toEqual({ hints: [] });
  expect(fetch).not.toHaveBeenCalled();
  const visible = { sourceBookId: visibleId, title: '新书名' };
  expect((await lookup('旧书名')).json()).toEqual({ hints: [visible] });
  expect((await lookup('可见别名')).json()).toEqual({ hints: [visible] });
  expect(fetch.mock.calls.map(([id]) => id)).toEqual([visibleId, visibleId]);
  expect((await lookup('隐藏别名', ctx.adminToken)).json()).toEqual({ hints: [{ sourceBookId: hiddenId, title: '新书名' }] });
});
