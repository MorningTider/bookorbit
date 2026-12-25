import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as unzipper from 'unzipper';
import { load } from 'cheerio';
import type { FollowCatalog } from '@bookorbit/types';
import { writeZipArchive } from '../../common/utils/zip-rewrite';
import { appendFollowEpub, establishFollowBaseline, establishFollowBaselineFromReference } from './book-follow-epub';

const catalog: FollowCatalog = {
  provider: 'fanqie',
  sourceBookId: '1234567890123456',
  title: '作品',
  status: 'ongoing',
  statusEvidence: '连载中',
  restrictedChapters: 0,
  chapters: [
    { id: '101', title: '第一章' },
    { id: '102', title: '第二章' },
    { id: '103', title: '第三章' },
  ],
};
let directory: string;
async function fixture(
  name: string,
  count: number,
  options: {
    revised?: boolean;
    lastBody?: string;
    title?: string;
    identifier?: string;
    asset?: string;
    reordered?: boolean;
    volumeText?: string;
    legacyImage?: boolean;
    headings?: string[];
    navTarget?: string;
  } = {},
) {
  const path = join(directory, name);
  const chapters = catalog.chapters.slice(0, count).map((chapter, i) => ({ ...chapter, title: options.headings?.[i] ?? chapter.title }));
  const order = options.reordered ? [...chapters].reverse() : chapters;
  const opf = `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${options.title ?? '作品'}</dc:title><dc:identifier id="uid">${options.identifier ?? 'original-uid'}</dc:identifier><dc:creator>原作者</dc:creator><dc:description>保留的简介</dc:description></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/><item id="style" href="style.css" media-type="text/css"/>${chapters.map((chapter) => `<item id="c${chapter.id}" href="${chapter.id}.xhtml" media-type="application/xhtml+xml"/>`).join('')}</manifest><spine toc="ncx">${order.map((chapter) => `<itemref idref="c${chapter.id}"/>`).join('')}</spine></package>`;
  const entries = [
    { name: 'mimetype', source: Buffer.from('application/epub+zip'), store: true },
    {
      name: 'META-INF/container.xml',
      source: Buffer.from('<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>'),
    },
    { name: 'OEBPS/content.opf', source: Buffer.from(opf) },
    { name: 'OEBPS/style.css', source: Buffer.from(options.asset ?? 'p { margin: 0; }') },
    {
      name: 'OEBPS/nav.xhtml',
      source: Buffer.from(
        `<html xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol>${order.map((chapter) => `<li><a href="${chapter.id}.xhtml">${chapter.title}</a></li>`).join('')}</ol></nav></body></html>`,
      ),
    },
    {
      name: 'OEBPS/toc.ncx',
      source: Buffer.from(
        `<ncx><navMap>${order.map((chapter) => `<navPoint id="n${chapter.id}"><navLabel><text>${chapter.title}</text></navLabel><content src="${chapter.id}.xhtml"/></navPoint>`).join('')}</navMap></ncx>`,
      ),
    },
    ...chapters.map((chapter, i) => ({
      name: `OEBPS/${chapter.id}.xhtml`,
      source: Buffer.from(
        `<html><head><link href="style.css"/></head><body><h1>${chapter.title}</h1><p id="anchor-${chapter.id}">${options.revised && i === 0 ? '修订正文' : i === 2 && options.lastBody ? options.lastBody : '原始正文'}</p></body></html>`,
      ),
    })),
  ];
  if (options.navTarget) {
    const nav = entries.find((entry) => entry.name === 'OEBPS/nav.xhtml')!;
    nav.source = Buffer.from(nav.source.toString().replace('101.xhtml', options.navTarget));
  }
  if (options.volumeText !== undefined) {
    entries[2]!.source = Buffer.from(
      opf
        .replace('</manifest>', '<item id="volume" href="aux_00001.xhtml" media-type="application/xhtml+xml"/></manifest>')
        .replace('<spine toc="ncx">', '<spine toc="ncx"><itemref idref="volume"/>'),
    );
    entries.push({ name: 'OEBPS/aux_00001.xhtml', source: Buffer.from(`<html><body><h1>第一卷 初始</h1>${options.volumeText}</body></html>`) });
  }
  if (options.legacyImage) {
    entries[2]!.source = Buffer.from(opf.replace('</manifest>', '<item id="legacy-image" href="legacy.png" media-type="image/png"/></manifest>'));
    const chapter = entries.find((entry) => entry.name === 'OEBPS/101.xhtml')!;
    chapter.source = Buffer.from(chapter.source.toString().replace('</p>', '<img src="legacy.png"/></p>'));
    entries.push({
      name: 'OEBPS/legacy.png',
      source: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD1sAAAAASUVORK5CYII=', 'base64'),
    });
  }
  await writeZipArchive(path, entries);
  return path;
}
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'book-follow-'));
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

describe('EPUB follow append integrity', () => {
  it('keeps old labels and anchors through two updates after renumbering, but refuses a retargeted link', async () => {
    const original = await fixture('numbered.epub', 1, { headings: ['第455章 开篇'] });
    const before = { ...catalog, chapters: [{ id: '101', title: '第455章 开篇' }] };
    const baseline = await establishFollowBaseline(original, before);
    const headings = ['第456章 开篇', '第457章 后续', '第458章 末章'];
    const revised = { ...catalog, chapters: catalog.chapters.map((ch, i) => ({ ...ch, title: headings[i]! })) };
    await expect(establishFollowBaseline(original, revised)).rejects.toThrow('目录与源章节');
    const first = join(directory, 'first.epub');
    const firstMapping = await appendFollowEpub(original, await fixture('new.epub', 2, { headings, revised: true }), first, baseline, {
      ...revised,
      chapters: revised.chapters.slice(0, 2),
    });
    expect(firstMapping[0]).toEqual(baseline[0]);
    const final = join(directory, 'final.epub');
    await appendFollowEpub(first, await fixture('last.epub', 3, { headings }), final, firstMapping, revised);
    const zip = await unzipper.Open.file(final);
    for (const name of ['nav.xhtml', 'toc.ncx']) {
      const data = load((await zip.files.find((e) => e.path === 'OEBPS/' + name)!.buffer()).toString(), { xml: true })
        .root()
        .text();
      expect(data).toContain('第455章 开篇');
      expect(data).not.toContain('第456章 开篇');
      expect(data).toContain('第458章 末章');
    }
    const old = await unzipper.Open.file(original);
    expect(await zip.files.find((e) => e.path.endsWith('/101.xhtml'))!.buffer()).toEqual(
      await old.files.find((e) => e.path.endsWith('/101.xhtml'))!.buffer(),
    );
    const broken = await fixture('wrong.epub', 3, { headings, navTarget: '102.xhtml' });
    await expect(appendFollowEpub(original, broken, join(directory, 'bad.epub'), baseline, revised)).rejects.toThrow('链接');
  });
  it('skips generated volume heading pages only when they contain no body text', async () => {
    expect(await establishFollowBaseline(await fixture('volume.epub', 3, { volumeText: '' }), catalog)).toHaveLength(3);
    await expect(establishFollowBaseline(await fixture('volume-body.epub', 3, { volumeText: '<p>实际正文</p>' }), catalog)).rejects.toThrow();
  });
  it('requires exact full-body source word counts for new web-preview chapters', async () => {
    const original = await fixture('word-old.epub', 2);
    const incoming = await fixture('word-new.epub', 3);
    const baseline = await establishFollowBaseline(original, catalog);
    const withPreview = { ...catalog, chapters: catalog.chapters.map((chapter, i) => (i === 2 ? { ...chapter, webReaderLocked: true } : chapter)) };
    const output = join(directory, 'word-output.epub');
    await expect(appendFollowEpub(original, incoming, output, baseline, withPreview)).rejects.toThrow('字数');
    await expect(appendFollowEpub(original, incoming, output, baseline, withPreview, new Map([['103', 2382]]))).rejects.toThrow(
      'chapter-length:3:2382:4',
    );
    expect(await appendFollowEpub(original, incoming, output, baseline, withPreview, new Map([['103', 4]]))).toHaveLength(3);
  });
  it('accepts only the exact Fanqie Han interpunct convention and preserves the complete new chapter', async () => {
    const original = await fixture('dot-old.epub', 2);
    const baseline = await establishFollowBaseline(original, catalog);
    const locked = { ...catalog, chapters: catalog.chapters.map((chapter, i) => ({ ...chapter, webReaderLocked: i === 2 })) };
    const output = join(directory, 'dot-output.epub');
    const lastBody = '甲'.repeat(2361) + '乙·丙·丁';
    const incoming = await fixture('dot-new.epub', 3, { lastBody });
    for (const count of [2363, 2365, 2367]) {
      await expect(appendFollowEpub(original, incoming, output, baseline, locked, new Map([['103', count]]))).rejects.toThrow('chapter-length:3:');
    }
    const counts = new Map([['103', 2364]]);
    const other = await fixture('bad.epub', 3, { lastBody: lastBody.replaceAll('·', '。') });
    await expect(appendFollowEpub(original, other, output, baseline, locked, counts)).rejects.toThrow('chapter-length:3:2364:2366');
    await appendFollowEpub(original, incoming, output, baseline, locked, counts);
    const zip = await unzipper.Open.file(output);
    expect((await zip.files.find((e) => e.path.endsWith('/103.xhtml'))!.buffer()).toString()).toContain(lastBody);
  });
  it('verifies an old title against the source file without changing original bytes', async () => {
    const original = await fixture('alias.epub', 2, { title: '旧书名' });
    const reference = await fixture('reference.epub', 3);
    const bytes = await readFile(original);
    expect(await establishFollowBaselineFromReference(original, reference, catalog)).toHaveLength(2);
    expect(await readFile(original)).toEqual(bytes);
  });
  it('refuses a renamed book whose existing chapter content differs from the source', async () => {
    const original = await fixture('alias-revised.epub', 2, { title: '旧书名', revised: true });
    await expect(establishFollowBaselineFromReference(original, await fixture('reference.epub', 3), catalog)).rejects.toThrow('正文');
  });
  it('keeps local chapters when a verified import source revises old text, and remains appendable', async () => {
    const original = await fixture('preserved.epub', 1, { title: '旧书名' });
    const reference = await fixture('revised-reference.epub', 3, { revised: true });
    const baseline = await establishFollowBaselineFromReference(original, reference, catalog, true);
    const first = join(directory, 'first.epub');
    const twoChapters = { ...catalog, chapters: catalog.chapters.slice(0, 2) };
    const incoming = await fixture('revised-two.epub', 2, { revised: true });
    const firstSnapshot = await appendFollowEpub(original, incoming, first, baseline, twoChapters);
    expect(firstSnapshot[0]).toEqual(baseline[0]);
    const second = join(directory, 'second.epub');
    const finalSnapshot = await appendFollowEpub(first, reference, second, firstSnapshot, catalog);
    expect(finalSnapshot).toHaveLength(3);
    const originalZip = await unzipper.Open.file(original);
    const finalZip = await unzipper.Open.file(second);
    expect(await finalZip.files.find((entry) => entry.path === 'OEBPS/101.xhtml')!.buffer()).toEqual(
      await originalZip.files.find((entry) => entry.path === 'OEBPS/101.xhtml')!.buffer(),
    );
  });
  it('retains old chapter images that are absent from a fresh source download', async () => {
    const original = await fixture('illustrated.epub', 2, { legacyImage: true });
    const incoming = await fixture('without-old-image.epub', 3);
    const baseline = await establishFollowBaseline(original, catalog);
    const output = join(directory, 'retained-image.epub');
    await appendFollowEpub(original, incoming, output, baseline, catalog);
    const originalZip = await unzipper.Open.file(original);
    const result = await unzipper.Open.file(output);
    for (const name of ['OEBPS/101.xhtml', 'OEBPS/legacy.png']) {
      expect(await result.files.find((entry) => entry.path === name)!.buffer()).toEqual(
        await originalZip.files.find((entry) => entry.path === name)!.buffer(),
      );
    }
    const opf = load((await result.files.find((entry) => entry.path.endsWith('.opf'))!.buffer()).toString(), { xml: true });
    expect(opf('manifest > item[id="legacy-image"]').attr('href')).toBe('legacy.png');
  });
  it('still rejects local edits after the baseline was established', async () => {
    const original = await fixture('local.epub', 2);
    const baseline = await establishFollowBaseline(original, catalog);
    await fixture('local.epub', 2, { revised: true });
    await expect(appendFollowEpub(original, await fixture('fresh.epub', 3), join(directory, 'bad.epub'), baseline, catalog)).rejects.toThrow('本地');
  });
  it('does not use a source reference to accept an explicitly split book', async () => {
    const original = await fixture('alias-split.epub', 2, { title: '旧书名·第一册' });
    await expect(establishFollowBaselineFromReference(original, await fixture('reference.epub', 3), catalog)).rejects.toThrow('分册');
  });
  it('appends both navigation formats while keeping old chapter bytes, anchors and metadata', async () => {
    const original = await fixture('old.epub', 2);
    const incoming = await fixture('incoming.epub', 3, { identifier: 'remote-new-id' });
    const before = await readFile(original);
    const baseline = await establishFollowBaseline(original, catalog);
    const output = join(directory, 'updated.epub');
    const snapshot = await appendFollowEpub(original, incoming, output, baseline, catalog);
    const oldZip = await unzipper.Open.file(original);
    const result = await unzipper.Open.file(output);
    for (const name of ['OEBPS/101.xhtml', 'OEBPS/102.xhtml', 'OEBPS/style.css']) {
      expect(await result.files.find((entry) => entry.path === name)!.buffer()).toEqual(
        await oldZip.files.find((entry) => entry.path === name)!.buffer(),
      );
    }
    const opf = load((await result.files.find((entry) => entry.path.endsWith('.opf'))!.buffer()).toString(), { xml: true });
    expect(opf('dc\\:identifier').text()).toBe('original-uid');
    expect(opf('dc\\:description').text()).toBe('保留的简介');
    expect(opf('spine > itemref').length).toBe(3);
    const nav = (await result.files.find((entry) => entry.path.endsWith('nav.xhtml'))!.buffer()).toString();
    const ncx = (await result.files.find((entry) => entry.path.endsWith('toc.ncx'))!.buffer()).toString();
    expect(load(nav, { xml: true })('nav').text()).toContain('第三章');
    expect(load(ncx, { xml: true })('navMap').text()).toContain('第三章');
    expect(snapshot).toHaveLength(3);
    expect(await readFile(original)).toEqual(before);
  });
  it.each([{ asset: 'p { margin: 10px; }' }, { reordered: true }])('refuses changed existing content or resources: %j', async (options) => {
    const original = await fixture('old.epub', 2);
    const incoming = await fixture('incoming.epub', 3, options);
    const before = await readFile(original);
    await expect(
      appendFollowEpub(original, incoming, join(directory, 'output.epub'), await establishFollowBaseline(original, catalog), catalog),
    ).rejects.toThrow();
    expect(await readFile(original)).toEqual(before);
  });
  it('does not bind a split book to the full source catalogue', async () => {
    await expect(establishFollowBaseline(await fixture('split.epub', 2, { title: '作品·第一册' }), catalog)).rejects.toThrow('分册');
  });
});
