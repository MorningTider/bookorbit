import { ConflictException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { load } from 'cheerio';
import sharp from 'sharp';
import * as unzipper from 'unzipper';
import type { FollowChapterSnapshot, FollowCatalog } from '@bookorbit/types';
import { assertSourceEpub } from './validate-source-epub';
import { appendInlineVolumeToc } from './book-follow-inline-toc';
import {
  chapterBodyText,
  checkedEpubChunks,
  duplicateChapterPosition,
  epubExpansionBudget,
  removeHiddenChapterContent,
} from '../../common/utils/epub-validation';
import { resolveEpubHref } from '../../common/utils/epub-navigation-path.utils';
import { isGeneratedVolumePage } from '../../common/utils/epub-xhtml.utils';
import { writeZipArchive, type ZipRewriteEntry } from '../../common/utils/zip-rewrite';

export class FollowBaselineReferenceRequired extends ConflictException {}

function checkedChunks(entry: unzipper.File) {
  return checkedEpubChunks(entry, () => new ConflictException('追更资源与声明大小不符'));
}

async function resourceHash(entry: unzipper.File) {
  const hash = createHash('sha256');
  for await (const data of checkedChunks(entry)) hash.update(data);
  return hash.digest('hex');
}

async function imageMetadata(entry: unzipper.File) {
  // Sharp buffers streamed input before reading metadata. Keep only one image on disk at a time.
  const directory = await mkdtemp(join(tmpdir(), 'bookorbit-follow-image-'));
  try {
    const path = join(directory, 'image');
    await pipeline(checkedChunks(entry), createWriteStream(path, { flags: 'wx', mode: 0o600 }));
    return await sharp(path).metadata();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function open(path: string) {
  await assertSourceEpub(path);
  const zip = await unzipper.Open.file(path);
  const files = new Map(zip.files.filter((entry) => entry.type === 'File').map((entry) => [entry.path, entry]));
  const read = async (name: string) => {
    const entry = files.get(name);
    if (!entry || entry.uncompressedSize > 2 * 1024 * 1024) throw new ConflictException('追更资源缺失或超过大小限制');
    const chunks: Buffer[] = [];
    for await (const data of checkedChunks(entry)) chunks.push(data);
    return Buffer.concat(chunks);
  };
  const container = load((await read('META-INF/container.xml')).toString('utf8'), { xml: true });
  const opfPath = container('rootfile').first().attr('full-path');
  if (!opfPath) throw new ConflictException('EPUB 缺少 OPF');
  const $ = load((await read(opfPath)).toString('utf8'), { xml: true });
  const manifest = new Map(
    $('manifest > item')
      .toArray()
      .map((node) => {
        const item = $(node);
        const href = item.attr('href') ?? '';
        return [
          item.attr('id')!,
          {
            path: posix.join(posix.dirname(opfPath), decodeURIComponent(href.split('#')[0]!)),
            xml: $.xml(node),
            type: item.attr('media-type'),
            properties: item.attr('properties'),
          },
        ];
      }),
  );
  const spine = $('spine > itemref')
    .toArray()
    .map((node) => {
      const id = $(node).attr('idref')!;
      const item = manifest.get(id);
      if (!item) throw new ConflictException('EPUB 阅读顺序无效');
      return { ...item, id, spineXml: $.xml(node) };
    });
  return { files, read, opfPath, $, manifest, spine };
}

type FollowEpub = Awaited<ReturnType<typeof open>>;
const fileChanged = '本地文件发生变化，请重新核对目录映射';

export async function establishFollowBaseline(path: string, catalog: FollowCatalog): Promise<FollowChapterSnapshot[]> {
  return readFollowBaseline(await open(path), catalog);
}

function sameChapter(saved: FollowChapterSnapshot, found: FollowChapterSnapshot) {
  return found.id === saved.id && found.title === saved.title && found.href === saved.href && found.sha256 === saved.sha256;
}

interface OutputChecks {
  retainedChapters: number;
  retainedIntroduction?: string;
}

async function verifySnapshot(path: string, catalog: FollowCatalog, expected: readonly FollowChapterSnapshot[], output?: OutputChecks) {
  // Local XHTML has titles and paths but cannot prove the provider's chapter IDs.
  const recorded = { ...catalog, chapters: [...expected] };
  const ids = new Set(expected.map((chapter) => chapter.id));
  if (ids.size !== expected.length || ids.has('')) throw new ConflictException(fileChanged);
  const actual = await readFollowBaseline(await open(path), recorded, { verifiedReference: true, output });
  if (actual.length !== expected.length || expected.some((chapter, index) => !sameChapter(chapter, actual[index]!)))
    throw new ConflictException(fileChanged);
  return recorded.chapters;
}

export async function verifiedAppliedBaseline(path: string, catalog: FollowCatalog, applied: readonly FollowChapterSnapshot[] | null | undefined) {
  if (!applied?.length) throw new ConflictException(fileChanged);
  return verifySnapshot(path, catalog, applied).catch(() => {
    throw new ConflictException(fileChanged);
  });
}

export async function verifiedAppendBaseline(
  path: string,
  catalog: FollowCatalog,
  previous: readonly FollowChapterSnapshot[],
  applied: readonly FollowChapterSnapshot[] | null | undefined,
) {
  if (!previous.length || !applied || applied.length <= previous.length || previous.some((chapter, i) => !sameChapter(chapter, applied[i]!)))
    throw new ConflictException(fileChanged);
  return verifiedAppliedBaseline(path, catalog, applied);
}

function relativeEpubPath(from: string, href: string) {
  let relative: string;
  try {
    relative = decodeURIComponent(href.split('#')[0]!);
  } catch {
    throw new ConflictException('EPUB 链接编码无效');
  }
  if (!relative || /^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(relative) || relative.includes('\\')) throw new ConflictException('EPUB 链接路径无效');
  return posix.join(posix.dirname(from), relative);
}

function illustrationVerifier(epub: FollowEpub) {
  const images = new Set([...epub.manifest.values()].filter((item) => item.type?.startsWith('image/')).map((item) => item.path));
  const verified = new Set<string>();
  async function validImage(href: string, src: string) {
    try {
      const path = relativeEpubPath(href, src);
      const entry = epub.files.get(path);
      if (!entry || !images.has(path)) return false;
      if (verified.has(path)) return true;
      const meta = await imageMetadata(entry);
      if (!meta.width || !meta.height) return false;
      verified.add(path);
      return true;
    } catch {
      return false;
    }
  }
  return async ($: ReturnType<typeof load>, href: string, position: number) => {
    const elements = $('body img,body image');
    for (const element of elements) {
      const image = $(element);
      const src = image.attr('src') ?? image.attr('href') ?? image.attr('xlink:href');
      if (!src || !(await validImage(href, src.trim()))) throw new ConflictException(`chapter-image:${position}`);
    }
    return elements.length > 0 || $('body svg').find('path,rect,circle,ellipse,line,polygon,polyline,text').length > 0;
  };
}

type VolumePages = Map<string, { title: string; before: number }>;

interface AppendChecks {
  previous: readonly FollowChapterSnapshot[];
  volumes: VolumePages;
  wordCounts: ReadonlyMap<string, number>;
  introduction?: string;
}

function checkWordCount(body: string, position: number, expected: number | undefined) {
  if (!expected) throw new ConflictException('新增章节字数无法确认，未更新原文件');
  // Fanqie can omit the interpunct between Han characters from its published count.
  if (body.length !== expected && body.replace(/(\p{Script=Han})·(?=\p{Script=Han})/gu, '$1').length !== expected)
    throw new ConflictException(['chapter-length', position, expected, body.length].join(':'));
}

async function readFollowBaseline(
  epub: FollowEpub,
  catalog: FollowCatalog,
  { verifiedReference, append, output }: { verifiedReference?: boolean; append?: AppendChecks; output?: OutputChecks } = {},
): Promise<FollowChapterSnapshot[]> {
  const title = epub.$('metadata').find('dc\\:title,title').first().text().trim();
  if (title !== catalog.title && /(?:第[一二三四五六七八九十百千\d]+[册部卷]|[上下中][册部卷]|vol(?:ume)?\.?\s*\d+)/i.test(title))
    throw new ConflictException('文件可能为分册，不能按整部作品自动关联');
  if (!verifiedReference && title !== catalog.title) throw new FollowBaselineReferenceRequired('文件书名与原来源不同，需要核验来源参考文件');
  const snapshot: FollowChapterSnapshot[] = [];
  const verifyImages = illustrationVerifier(epub);
  const seen = new Set<string>();
  const bodies = new Map<string, number>();
  for (const item of epub.spine) {
    if (seen.has(item.path)) throw new ConflictException('EPUB 阅读顺序重复引用同一章');
    seen.add(item.path);
    const body = await epub.read(item.path);
    const $ = load(body.toString('utf8'), { xml: true });
    const title = $('h1,h2,h3').first().text().trim();
    const filename = posix.basename(item.path);
    if (isGeneratedVolumePage(filename, $, title)) {
      if (append && snapshot.length >= append.previous.length) {
        append.volumes.set(item.path, { title, before: snapshot.length });
      }
      continue;
    }
    if (!snapshot.length && filename === 'aux_00000.xhtml' && title === '简介') {
      if (append) append.introduction = item.path;
      continue;
    }
    if (!snapshot.length && filename === 'table-of-contents.html' && title === '目录') continue;
    if (!title && snapshot.length === 0 && /(?:cover|title|nav|toc)/i.test(item.path)) continue;
    const chapter = catalog.chapters[snapshot.length];
    const saved = append?.previous[snapshot.length];
    const retainedHeading = saved && saved.id === chapter?.id && saved.href === item.path && saved.title === title;
    if (!chapter || (title !== chapter.title && !retainedHeading)) throw new ConflictException('目录与源章节不完全对应，需要人工核对');
    if (!saved) {
      if (output?.retainedIntroduction && referencesPage($, item.path, output.retainedIntroduction))
        throw new ConflictException('正文引用的简介与原有共享资源冲突，不能自动合并');
      const position = snapshot.length + 1;
      removeHiddenChapterContent($);
      const text = chapterBodyText($);
      const illustrated = await verifyImages($, item.path, position);
      if (!illustrated) {
        if (!text || text === title.normalize('NFC').replace(/\s/g, '')) throw new ConflictException(`chapter-empty:${position}`);
        if (output) {
          const prior = duplicateChapterPosition(bodies, text, position);
          if (prior && position > output.retainedChapters) throw new ConflictException(`chapter-duplicate:${prior}:${position}`);
        }
      }
      if (append && chapter.webReaderLocked) checkWordCount($('body').text().replace(/\s/g, ''), position, append.wordCounts.get(chapter.id));
    }
    snapshot.push({ ...chapter, href: item.path, sha256: createHash('sha256').update(body).digest('hex') });
  }
  if (!snapshot.length) throw new ConflictException('未找到可核对的正文目录');
  return snapshot;
}

export async function establishFollowBaselineFromReference(
  original: string,
  reference: string,
  catalog: FollowCatalog,
  verifiedImportIdentity = false,
) {
  const expected = await readFollowBaseline(await open(reference), catalog, { verifiedReference: true });
  const actual = await readFollowBaseline(await open(original), catalog, { verifiedReference: true });
  if (expected.length !== catalog.chapters.length || actual.length > expected.length)
    throw new ConflictException('来源参考文件不完整，无法确认作品版本');
  for (let i = 0; i < actual.length; i++) {
    const old = actual[i]!;
    const fresh = expected[i]!;
    if (old.id !== fresh.id || old.title !== fresh.title || old.href !== fresh.href || (!verifiedImportIdentity && old.sha256 !== fresh.sha256))
      throw new ConflictException('书名变化之外存在正文或章节布局差异，需要人工核对');
  }
  return actual;
}

export async function followEpubTitle(path: string) {
  const epub = await open(path);
  return epub.$('metadata').find('dc\\:title,title').first().text().trim();
}

/** For a visual comparison only. Never use an unverified TOC to assign chapter identities. */
export async function previewFollowTitles(path: string) {
  const epub = await open(path);
  const items = [...epub.manifest.values()];
  const nav = items.find((item) => item.properties?.split(/\s+/).includes('nav')) ?? items.find((item) => item.type === 'application/x-dtbncx+xml');
  if (!nav) throw new ConflictException('原书没有可对照的导航目录');
  const $ = load((await epub.read(nav.path)).toString('utf8'), { xml: true });
  const links = nav.type === 'application/x-dtbncx+xml' ? $('navMap navPoint > navLabel') : $('nav[epub\\:type="toc"] a');
  return links.toArray().map((node) => $(node).text().trim().slice(0, 300));
}

function referencesPage($: ReturnType<typeof load>, href: string, page: string) {
  const base = posix.dirname(href) + '/';
  for (const node of $('[href],[src],[data],[xlink\\:href]')) {
    for (const key of ['href', 'src', 'data', 'xlink:href']) {
      const target = $(node).attr(key)?.trim();
      if (target && resolveEpubHref(target, base).split('#')[0] === page) return true;
    }
  }
  return false;
}

function mergedEntries(old: FollowEpub, next: FollowEpub, changed: Map<string, Buffer>, archiveBytes: number) {
  const entries: ZipRewriteEntry[] = [];
  let remaining = epubExpansionBudget(archiveBytes);
  function add(name: string, source: Buffer | unzipper.File) {
    remaining -= Buffer.isBuffer(source) ? source.length : source.uncompressedSize;
    if (remaining < 0) throw new ConflictException('追更文件解压体积超过限制');
    entries.push({
      name,
      source: Buffer.isBuffer(source) ? source : () => Readable.from(checkedChunks(source), { objectMode: false }),
      store: name === 'mimetype',
    });
  }
  add('mimetype', Buffer.from('application/epub+zip'));
  for (const [name, entry] of old.files) {
    if (name !== 'mimetype') add(name, changed.get(name) ?? entry);
  }
  for (const [name, entry] of next.files) if (!old.files.has(name)) add(name, entry);
  return entries;
}

export async function appendFollowEpub(
  original: string,
  incoming: string,
  output: string,
  baseline: FollowChapterSnapshot[],
  catalog: FollowCatalog,
  wordCounts: ReadonlyMap<string, number> = new Map(),
) {
  const old = await open(original);
  const next = await open(incoming);
  const volumes: VolumePages = new Map();
  const append: AppendChecks = { previous: baseline, volumes, wordCounts };
  const nextSnapshot = await readFollowBaseline(next, catalog, { verifiedReference: true, append });
  if (nextSnapshot.length !== catalog.chapters.length || nextSnapshot.length <= baseline.length || old.opfPath !== next.opfPath)
    throw new ConflictException('新文件目录不完整或 EPUB 布局发生变化');
  const renamed = new Map<string, { before: string; after: string }>();
  for (let i = 0; i < baseline.length; i++) {
    const saved = baseline[i]!;
    const candidate = nextSnapshot[i]!;
    if (
      candidate.id !== saved.id ||
      candidate.href !== saved.href ||
      createHash('sha256')
        .update(await old.read(saved.href))
        .digest('hex') !== saved.sha256
    )
      throw new ConflictException('已有章节身份、顺序或本地文件发生变化，需要重新核对');
    if (saved.title !== candidate.title) renamed.set(saved.href, { before: saved.title, after: candidate.title });
  }
  if (next.spine.length <= old.spine.length || old.spine.some((item, i) => next.spine[i]?.path !== item.path || next.spine[i]?.id !== item.id))
    throw new ConflictException('新文件阅读顺序不是原目录的追加');
  const additions = [...next.manifest.entries()].filter(([id]) => !old.manifest.has(id));
  for (const [id, item] of old.manifest) {
    const candidate = next.manifest.get(id);
    if (!candidate) {
      if (
        item.type === 'application/x-dtbncx+xml' ||
        item.properties?.split(/\s+/).includes('nav') ||
        posix.basename(item.path) === 'table-of-contents.html'
      )
        throw new ConflictException('来源文件缺少原有导航目录');
      continue;
    }
    if (item.path !== candidate.path || item.type !== candidate.type) throw new ConflictException('EPUB 原有资源映射发生变化');
  }
  for (const [, item] of additions) if (old.files.has(item.path)) throw new ConflictException('EPUB 新资源与旧资源冲突');
  old.$('manifest').append(additions.map(([, item]) => item.xml).join(''));
  old.$('spine').append(
    next.spine
      .slice(old.spine.length)
      .map((item) => item.spineXml)
      .join(''),
  );
  const changed = new Map<string, Buffer>([[old.opfPath, Buffer.from(old.$.xml())]]);
  let navigationCount = 0;
  for (const [id, item] of old.manifest) {
    if (
      item.type !== 'application/x-dtbncx+xml' &&
      !item.properties?.split(/\s+/).includes('nav') &&
      posix.basename(item.path) !== 'table-of-contents.html'
    )
      continue;
    navigationCount++;
    const oldNav = load((await old.read(item.path)).toString('utf8'), { xml: true });
    const newNav = load((await next.read(next.manifest.get(id)!.path)).toString('utf8'), { xml: true });
    if (appendInlineVolumeToc(item.path, oldNav, newNav, baseline, nextSnapshot, volumes)) {
      changed.set(item.path, Buffer.from(oldNav.xml()));
      continue;
    }
    const selector =
      item.type === 'application/x-dtbncx+xml'
        ? 'navMap'
        : oldNav('nav[epub\\:type="toc"] > ol').length === 1
          ? 'nav[epub\\:type="toc"] > ol'
          : 'nav[epub\\:type="toc"]';
    if (oldNav(selector).length !== 1 || newNav(selector).length !== 1) throw new ConflictException('无法安全追加 EPUB 目录');
    const existing = oldNav(selector)
      .children(item.type === 'application/x-dtbncx+xml' ? 'navPoint' : 'li')
      .toArray();
    const candidate = newNav(selector)
      .children(item.type === 'application/x-dtbncx+xml' ? 'navPoint' : 'li')
      .toArray();
    if (candidate.length <= existing.length) throw new ConflictException('源 EPUB 目录不是平铺追加结构');
    const link = (xml: ReturnType<typeof load>, node: (typeof existing)[number]) => {
      const element = xml(node);
      const target = element.find('content,a');
      if (target.length !== 1) throw new ConflictException('源 EPUB 目录不是平铺追加结构');
      return { title: element.text().trim(), href: target.attr('src') ?? target.attr('href') };
    };
    for (const [i, node] of existing.entries()) {
      const before = link(oldNav, node);
      const after = link(newNav, candidate[i]!);
      if (!before.href || before.href !== after.href) throw new ConflictException('源目录改写了原有章节链接');
      if (before.title === after.title) continue;
      const change = renamed.get(relativeEpubPath(item.path, before.href));
      if (!change || change.before !== before.title || change.after !== after.title) throw new ConflictException('源目录改写了原有章节');
    }
    let chapterIndex = baseline.length;
    const linkedVolumes = new Set<string>();
    for (const node of candidate.slice(existing.length)) {
      const { href, title } = link(newNav, node);
      if (!href) throw new ConflictException('新增章节缺少目录链接');
      const path = relativeEpubPath(item.path, href);
      const volume = volumes.get(path);
      if (volume) {
        if (volume.before !== chapterIndex || volume.title !== title || linkedVolumes.has(path) || old.files.has(path))
          throw new ConflictException('新增卷目录与卷标题页不对应');
        linkedVolumes.add(path);
        continue;
      }
      if (nextSnapshot[chapterIndex]?.href !== path) throw new ConflictException('新增目录与新增正文不对应');
      chapterIndex++;
    }
    if (chapterIndex !== nextSnapshot.length) throw new ConflictException('新增目录与新增正文不对应');
    oldNav(selector).append(
      candidate
        .slice(existing.length)
        .map((node) => newNav.xml(node))
        .join(''),
    );
    changed.set(item.path, Buffer.from(oldNav.xml()));
  }
  if (!navigationCount) throw new ConflictException('原书没有可追加的 EPUB 导航目录');
  const chapterPaths = new Set(baseline.map((chapter) => chapter.href));
  const outputChecks: OutputChecks = { retainedChapters: baseline.length };
  for (const [name, before] of old.files) {
    const after = next.files.get(name);
    if (changed.has(name) || chapterPaths.has(name) || !after) continue;
    if (before.uncompressedSize === after.uncompressedSize && (await resourceHash(before)) === (await resourceHash(after))) continue;
    if (
      name !== append.introduction ||
      load((await old.read(name)).toString('utf8'), { xml: true })('body h1')
        .first()
        .text()
        .trim() !== '简介'
    )
      throw new ConflictException('已有共享资源发生变化，不能自动合并');
    outputChecks.retainedIntroduction = name;
  }
  const archiveBytes = (await stat(original)).size + (await stat(incoming)).size;
  await writeZipArchive(output, mergedEntries(old, next, changed, archiveBytes));
  return verifySnapshot(output, catalog, [...baseline, ...nextSnapshot.slice(baseline.length)], outputChecks);
}
