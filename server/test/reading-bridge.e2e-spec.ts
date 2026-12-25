import { stat, rename, utimes, symlink, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { Permission } from '@bookorbit/types';
import { computeFileHash } from '../src/common/utils/file-hash.utils';
import { audiobookProgress, bookFiles, bookLinkGroups, bookLinks, readingProgress } from '../src/db/schema';
import { AiClient } from '../src/modules/ai/ai-client.service';
import { AiSettingsService } from '../src/modules/ai/ai-settings.service';
import { seedAbsLibrary } from './e2e/abs-fixture';
import { createZipArchiveFixture } from './e2e/metadata-write/metadata-write-fixture-builder';
import {
  authHeader,
  closeAuthorizationMatrixE2EContext,
  createAuthorizationMatrixE2EContext,
  createUserAndLogin,
  grantLibraryAccess,
  type AuthorizationMatrixE2EContext,
  type TestUserSession,
} from './e2e/authorization-matrix/authorization-matrix-harness';

async function writeBook(folder: string, first = '甲遇见乙。') {
  const chapters = ['起航', '归来', '未知章节'];
  const body = [first, '当前章节内容', '未来章节内容'];
  await createZipArchiveFixture(folder, 'text/text.epub', [
    { path: 'mimetype', store: true, content: 'application/epub+zip' },
    {
      path: 'META-INF/container.xml',
      content:
        '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
    },
    {
      path: 'book.opf',
      content:
        '<package version="3.0" xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>跨版测试</dc:title><dc:language>zh</dc:language></metadata><manifest><item href="nav.xhtml" id="nav" properties="nav" media-type="application/xhtml+xml"/>' +
        chapters.map((_, i) => '<item href="' + i + '.xhtml" id="ch' + i + '" media-type="application/xhtml+xml"/>').join('') +
        '</manifest><spine>' +
        chapters.map((_, i) => '<itemref idref="ch' + i + '"/>').join('') +
        '</spine></package>',
    },
    {
      path: 'nav.xhtml',
      content:
        '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol>' +
        chapters.map((title, i) => '<li><a href="' + i + '.xhtml">' + title + '</a></li>').join('') +
        '</ol></nav></body></html>',
    },
    ...body.map((text, i) => ({
      path: i + '.xhtml',
      content: '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>' + chapters[i] + '</title></head><body><p>' + text + '</p></body></html>',
    })),
  ]);
}

describe('Reading bridge (e2e)', { timeout: 60000 }, () => {
  let ctx: AuthorizationMatrixE2EContext;
  let fixture: Awaited<ReturnType<typeof seedAbsLibrary>>;
  let reader: TestUserSession;
  let url: string;
  let fileId: number;

  beforeAll(async () => {
    ctx = await createAuthorizationMatrixE2EContext();
    fixture = await seedAbsLibrary(ctx);
    const { bookId, ebookId, libraryId, folderPath, tracks } = fixture;
    reader = await createUserAndLogin(ctx, { permissions: [Permission.LibraryGenerateStoryGuide] });
    await grantLibraryAccess(ctx, reader.userId, libraryId);
    await writeBook(folderPath);
    const [epub] = await ctx.db.select({ id: bookFiles.id }).from(bookFiles).where(eq(bookFiles.bookId, ebookId));
    fileId = epub.id;
    const path = join(folderPath, 'text/text.epub');
    const file = await stat(path);
    await ctx.db
      .update(bookFiles)
      .set({ ino: BigInt(file.ino), mtime: file.mtime, sizeBytes: file.size, fileHash: await computeFileHash(path) })
      .where(eq(bookFiles.id, fileId));
    const [group] = await ctx.db.insert(bookLinkGroups).values({ leadBookId: ebookId }).returning();
    await ctx.db.insert(bookLinks).values([
      { groupId: group.id, bookId },
      { groupId: group.id, bookId: ebookId },
    ]);
    await ctx.db.insert(readingProgress).values({ bookFileId: fileId, userId: reader.userId, percentage: 45, cfi: 'epubcfi(/6/4[ch1]!/4/2/1:0)' });
    await ctx.db
      .insert(audiobookProgress)
      .values({ userId: reader.userId, bookId, currentFileId: tracks[1].id, positionSeconds: 4.25, percentage: 54 });
    url = '/api/v1/books/' + ebookId + '/reading-bridge/' + fileId;
  });
  afterAll(async () => {
    if (ctx) await closeAuthorizationMatrixE2EContext(ctx);
  });
  afterEach(() => vi.restoreAllMocks());

  function chapters(direction: string, user = reader, audioBookId = fixture.bookId) {
    return ctx.app.inject({
      method: 'GET',
      url: url + '/chapters?direction=' + direction + '&audioBookId=' + audioBookId,
      headers: authHeader(user.accessToken),
    });
  }
  function recap(user = reader, payload: object = { consent: true }) {
    return ctx.app.inject({ method: 'POST', url: url + '/recap', headers: authHeader(user.accessToken), payload });
  }

  it('resolves both directions on linked editions without writing either position', async () => {
    const listen = await chapters('listen');
    expect(listen.statusCode, listen.body).toBe(200);
    expect(listen.json()).toMatchObject({ sourceTitle: '归来', match: { title: '归来', location: { at: 12000 }, fileId: fixture.tracks[1].id } });
    const read = await chapters('read');
    expect(read.json()).toMatchObject({ sourceTitle: '归来', match: { fileId, location: { cfi: 'epubcfi(/6/4!/4)' } } });
    expect(read.body).not.toContain('未来章节内容');
    expect(read.headers['cache-control']).toContain('no-store');
    const [playback] = await ctx.db.select().from(audiobookProgress).where(eq(audiobookProgress.userId, reader.userId));
    expect(playback.positionSeconds).toBe(4.25);
    const [progress] = await ctx.db.select().from(readingProgress).where(eq(readingProgress.userId, reader.userId));
    expect(progress.percentage).toBe(45);
  });

  it('isolates progress, links and recap permissions and rejects supplied progress', async () => {
    expect((await chapters('listen', fixture.peer)).json()).toMatchObject({ sourceTitle: null, match: null });
    expect((await chapters('read', fixture.peer)).json()).toMatchObject({ sourceTitle: null, match: null });
    expect([403, 404]).toContain((await chapters('listen', fixture.outsider)).statusCode);
    expect((await chapters('listen', reader, 2147483647)).statusCode).toBe(404);
    expect((await chapters('other')).statusCode).toBe(400);
    expect((await recap(fixture.peer)).statusCode).toBe(403);
    expect((await recap(reader, { consent: false })).statusCode).toBe(400);
    expect((await recap(reader, { consent: true, cfi: 'epubcfi(/6/6)' })).statusCode).toBe(400);
    expect((await recap()).json()).toMatchObject({ outcome: 'not-configured' });
  });

  async function enableAI() {
    const ai = ctx.app.get(AiClient);
    const settings = ctx.app.get(AiSettingsService);
    const config = await settings.snapshot();
    config.features['story-guides'].enabled = true;
    config.privacy['story-guides'] = { at: new Date().toISOString(), userId: reader.userId, username: reader.username };
    config.slots.fast.connectionId = 1;
    config.slots.fast.model = 'fiction';
    vi.spyOn(settings, 'snapshot').mockResolvedValue(config);
    const complete = vi.spyOn(ai, 'complete').mockResolvedValue({
      finish: 'stop',
      model: 'fiction',
      usage: { input: 10, output: 10 },
      text: '',
      json: {
        summary: '甲遇见乙。',
        characters: ['甲', '乙', '丙'],
        relations: [
          { from: '甲', to: '乙', label: '相遇' },
          { from: '甲', to: '丙', label: '无关' },
        ],
      },
    });
    return complete;
  }

  it('sends only completed text to the model and filters ungrounded names and edges', async () => {
    const complete = await enableAI();
    const response = await recap();
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toMatchObject({
      outcome: 'ready',
      sectionCount: 1,
      characters: ['甲', '乙'],
      relations: [{ from: '甲', to: '乙', label: '相遇' }],
    });
    expect(complete).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ userId: reader.userId, user: '甲遇见乙。' }));
    expect(response.headers['cache-control']).toContain('no-store');
  });

  it('withholds a replaced EPUB and symlinks before a scan, even with the original timestamp', async () => {
    const complete = await enableAI();
    const path = join(fixture.folderPath, 'text/text.epub');
    const original = await stat(path);
    const backup = path + '.previous';
    await rename(path, backup);
    try {
      await writeBook(fixture.folderPath, '未读内容。');
      await utimes(path, original.atime, original.mtime);
      expect((await recap()).json()).toMatchObject({ outcome: 'no-progress', summary: '' });
      await unlink(path);
      await symlink(backup, path);
      expect((await recap()).json()).toMatchObject({ outcome: 'no-progress', summary: '' });
      expect(complete).not.toHaveBeenCalled();
    } finally {
      await rename(backup, path);
      await ctx.db.update(readingProgress).set({ updatedAt: new Date() }).where(eq(readingProgress.bookFileId, fileId));
    }
  });
});
