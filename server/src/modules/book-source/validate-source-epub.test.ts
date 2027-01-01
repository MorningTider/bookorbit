import { describe, expect, it } from 'vitest';
import { ZipArchive } from 'archiver';
import { epubExpansionBudget } from '../../common/utils/epub-validation';
import { assertSourceEpub } from './validate-source-epub';

async function epub(overrides: Record<string, string | null> = {}): Promise<Buffer> {
  const entries: Record<string, string | null> = {
    mimetype: 'application/epub+zip',
    'META-INF/container.xml': '<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>',
    'OEBPS/content.opf': '<package><manifest><item id="chapter" href="chapter.xhtml"/></manifest><spine><itemref idref="chapter"/></spine></package>',
    'OEBPS/chapter.xhtml': '<html><body>测试章节</body></html>',
    ...overrides,
  };
  const archive = new ZipArchive();
  const bytes: Buffer[] = [];
  const result = new Promise<Buffer>((resolve, reject) => {
    archive.on('data', (chunk: Buffer) => bytes.push(chunk));
    archive.on('end', () => resolve(Buffer.concat(bytes)));
    archive.on('error', reject);
  });
  for (const [name, value] of Object.entries(entries)) if (value !== null) archive.append(value, { name });
  await archive.finalize();
  return result;
}

function withSpine(pages: Record<string, string>) {
  const names = Object.keys(pages);
  const manifest = names.map((name, i) => `<item id="p${i}" href="${name}"/>`).join('');
  const spine = names.map((_, i) => `<itemref idref="p${i}"/>`).join('');
  return epub({
    'OEBPS/content.opf': `<package><manifest>${manifest}</manifest><spine>${spine}</spine></package>`,
    ...Object.fromEntries(Object.entries(pages).map(([name, body]) => [`OEBPS/${name}`, body])),
  });
}

function divider(title: string, paragraph = `<p class="no-indent">${title}</p>`) {
  return `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>${title}</title></head><body><h1>${title}</h1>\n${paragraph}\n</body></html>`;
}

describe('downloaded EPUB validation', () => {
  it('scales the expansion budget for media-heavy books, while refusing excessive expansion in a small book', async () => {
    const mediaBytes = 9 * 1024 ** 3;
    expect(epubExpansionBudget(mediaBytes)).toBeGreaterThan(mediaBytes);
    const book = await epub({ 'OEBPS/media.jpg': 'image' });
    const directoryEntry = book.lastIndexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    expect(directoryEntry).toBeGreaterThan(0);
    book.writeUInt32LE(300 * 1024 ** 2, directoryEntry + 24);
    await expect(assertSourceEpub(book)).rejects.toThrow('解压体积过大');
  });

  it('accepts a complete reading order', async () => {
    await expect(assertSourceEpub(await epub())).resolves.toBeUndefined();
  });
  it('counts chapters across Tomato volumes even when the same volume number occurs twice', async () => {
    const book = await withSpine({
      'aux_00000.xhtml': divider('简介', '<p>作品简介</p>'),
      'table-of-contents.html': '<body><h1>目录</h1></body>',
      'aux_00001.xhtml': divider('第一卷 初始', ''),
      'chapter_00001.xhtml': '<body><h1>第一章</h1><p>正文一</p></body>',
      'aux_00002.xhtml': divider('第一卷：重逢'),
      'chapter_00002.xhtml': '<body><h1>第二章</h1><p>正文二</p></body>',
      'aux_00003.xhtml': divider('尾声 &amp; 后记'),
      'chapter_00003.xhtml': '<body><h1>第三章</h1><p>正文三</p></body>',
    });
    await expect(assertSourceEpub(book, { expectedChapters: 3 })).resolves.toBeUndefined();
    await expect(assertSourceEpub(book, { expectedChapters: 4 })).rejects.toThrow('目录 4 章，实际 3 章');
  });
  it.each([
    ['chapter_00001.xhtml', divider('第一卷')],
    ['aux_00001.xhtml', divider('简介', '<p>正文</p>')],
    ['aux_00001.xhtml', divider('第一卷').replace('<title>第一卷</title>', '<title>第二卷</title>')],
    ['aux_00001.xhtml', divider('第一卷', '<p>第一卷</p>')],
    ['aux_00001.xhtml', divider('第一卷', '<p class="no-indent">正文</p>')],
    ['aux_00001.xhtml', divider('第一卷', '<p class="no-indent">第一卷</p>正文')],
    ['aux_00001.xhtml', divider('第一卷', '<p class="no-indent">第一卷<img src="page.jpg"/></p>')],
    ['aux_00001.xhtml', divider('第一卷', '<p class="no-indent">第一卷</p><p>正文</p>')],
  ])('does not drop a possible chapter as a divider: %s %s', async (name, page) => {
    const book = await withSpine({ [name]: page, 'chapter_00002.xhtml': '<body>正文</body>' });
    await expect(assertSourceEpub(book, { expectedChapters: 1 })).rejects.toThrow('目录 1 章，实际 2 章');
  });
  it('rejects empty chapters, mismatched counts and repeated bodies before import', async () => {
    await expect(
      assertSourceEpub(await epub({ 'OEBPS/chapter.xhtml': '<body><h1>第一章</h1><p hidden>未加载</p></body>' }), { expectedChapters: 1 }),
    ).rejects.toThrow('空章');
    await expect(assertSourceEpub(await epub(), { expectedChapters: 2 })).rejects.toThrow('数量不符');
    const body = '内容'.repeat(80);
    await expect(
      assertSourceEpub(
        await epub({
          'OEBPS/content.opf':
            '<package><manifest><item id="a" href="chapter.xhtml"/><item id="b" href="next.xhtml"/></manifest><spine><itemref idref="a"/><itemref idref="b"/></spine></package>',
          'OEBPS/chapter.xhtml': '<body><h1>第一章</h1><p>' + body + '</p></body>',
          'OEBPS/next.xhtml': '<body><h1>第二章</h1><p>' + body + '</p></body>',
        }),
        { expectedChapters: 2 },
      ),
    ).rejects.toThrow('正文完全重复');
  });
  it('rejects an HTML error page masquerading as EPUB', async () => {
    await expect(assertSourceEpub(Buffer.from('<html>访问受限</html>'))).rejects.toThrow('有效的 EPUB');
  });
  it('rejects missing package or chapter files', async () => {
    await expect(assertSourceEpub(await epub({ 'OEBPS/content.opf': null }))).rejects.toThrow('OPF 缺失');
    await expect(assertSourceEpub(await epub({ 'OEBPS/chapter.xhtml': null }))).rejects.toThrow('资源缺失');
  });
  it('rejects an invalid media type and oversized structural XML', async () => {
    await expect(assertSourceEpub(await epub({ mimetype: 'text/html' }))).rejects.toThrow('类型标识无效');
    await expect(assertSourceEpub(await epub({ 'META-INF/container.xml': 'x'.repeat(1024 * 1024 + 1) }))).rejects.toThrow('过大');
  });
  it('rejects external manifest resources and nonexistent spine references', async () => {
    await expect(
      assertSourceEpub(
        await epub({
          'OEBPS/content.opf':
            '<package><manifest><item id="chapter" href="https://example.com/file"/></manifest><spine><itemref idref="chapter"/></spine></package>',
        }),
      ),
    ).rejects.toThrow('资源无效');
    await expect(
      assertSourceEpub(
        await epub({
          'OEBPS/content.opf':
            '<package><manifest><item id="chapter" href="chapter.xhtml"/></manifest><spine><itemref idref="missing"/></spine></package>',
        }),
      ),
    ).rejects.toThrow('章节缺失');
  });
});
