import { ConflictException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import { Transform } from 'node:stream';
import { load } from 'cheerio';
import * as unzipper from 'unzipper';
import type { FollowChapterSnapshot, FollowCatalog } from '@bookorbit/types';
import { assertSourceEpub } from './validate-source-epub';
import { writeZipArchive, type ZipRewriteEntry } from '../../common/utils/zip-rewrite';

export class FollowBaselineReferenceRequired extends ConflictException {}

async function open(path: string) {
  await assertSourceEpub(path);
  const zip = await unzipper.Open.file(path);
  const files = new Map(zip.files.filter((entry) => entry.type === 'File').map((entry) => [entry.path, entry]));
  const read = async (name: string) => {
    const entry = files.get(name);
    if (!entry || entry.uncompressedSize > 2 * 1024 * 1024) throw new ConflictException('追更资源缺失或超过大小限制');
    const stream = entry.stream();
    const chunks: Buffer[] = [];
    let size = 0;
    try {
      for await (const chunk of stream) {
        const bytes = Buffer.from(chunk as Uint8Array);
        size += bytes.length;
        if (size > 2 * 1024 * 1024) throw new ConflictException('追更资源超过大小限制');
        chunks.push(bytes);
      }
      return Buffer.concat(chunks);
    } finally {
      stream.destroy();
    }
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

export async function establishFollowBaseline(path: string, catalog: FollowCatalog): Promise<FollowChapterSnapshot[]> {
  return readFollowBaseline(path, catalog, false);
}

async function readFollowBaseline(
  path: string,
  catalog: FollowCatalog,
  verifiedReference: boolean,
  previous?: readonly FollowChapterSnapshot[],
): Promise<FollowChapterSnapshot[]> {
  const epub = await open(path);
  const title = epub.$('metadata').find('dc\\:title,title').first().text().trim();
  if (title !== catalog.title && /(?:第[一二三四五六七八九十百千\d]+[册部卷]|[上下中][册部卷]|vol(?:ume)?\.?\s*\d+)/i.test(title))
    throw new ConflictException('文件可能为分册，不能按整部作品自动关联');
  if (!verifiedReference && title !== catalog.title) throw new FollowBaselineReferenceRequired('文件书名与原来源不同，需要核验来源参考文件');
  const snapshot: FollowChapterSnapshot[] = [];
  for (const item of epub.spine) {
    const body = await epub.read(item.path);
    const $ = load(body.toString('utf8'), { xml: true });
    const title = $('h1,h2,h3').first().text().trim();
    const onlyHeading = $('body').text().replace(/\s+/g, '') === title.replace(/\s+/g, '');
    if (/^aux_\d+\.xhtml$/.test(posix.basename(item.path)) && /^第[一二三四五六七八九十百千\d]+[卷部篇]/.test(title) && onlyHeading) continue;
    if (
      snapshot.length === 0 &&
      ((posix.basename(item.path) === 'aux_00000.xhtml' && title === '简介') ||
        (posix.basename(item.path) === 'table-of-contents.html' && title === '目录'))
    )
      continue;
    if (!title && snapshot.length === 0 && /(?:cover|title|nav|toc)/i.test(item.path)) continue;
    const chapter = catalog.chapters[snapshot.length];
    const saved = previous?.[snapshot.length];
    const retainedHeading = saved && saved.id === chapter?.id && saved.href === item.path && saved.title === title;
    if (!chapter || (title !== chapter.title && !retainedHeading)) throw new ConflictException('目录与源章节不完全对应，需要人工核对');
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
  const expected = await readFollowBaseline(reference, catalog, true);
  const actual = await readFollowBaseline(original, catalog, true);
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
  const nextSnapshot = await readFollowBaseline(incoming, catalog, true, baseline);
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
  for (let i = baseline.length; i < nextSnapshot.length; i++) {
    const chapter = nextSnapshot[i]!;
    if (!chapter.webReaderLocked) continue;
    const expected = wordCounts.get(chapter.id);
    const $ = load((await next.read(chapter.href)).toString('utf8'), { xml: true });
    $('h1,h2,h3').first().remove();
    const body = $('body').text().replace(/\s/g, '');
    if (!expected) throw new ConflictException('新增章节字数无法确认，未更新原文件');
    // Fanqie can omit the interpunct between Han characters from its published count.
    if (body.length !== expected && body.replace(/(\p{Script=Han})·(?=\p{Script=Han})/gu, '$1').length !== expected)
      throw new ConflictException(['chapter-length', i + 1, expected, body.length].join(':'));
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
    const pathOf = (href: string) => posix.join(posix.dirname(item.path), decodeURIComponent(href.split('#')[0]!));
    for (const [i, node] of existing.entries()) {
      const before = link(oldNav, node);
      const after = link(newNav, candidate[i]!);
      if (!before.href || before.href !== after.href) throw new ConflictException('源目录改写了原有章节链接');
      if (before.title === after.title) continue;
      const change = renamed.get(pathOf(before.href));
      if (!change || change.before !== before.title || change.after !== after.title) throw new ConflictException('源目录改写了原有章节');
    }
    const addedPaths = candidate.slice(existing.length).map((node) => {
      const { href } = link(newNav, node);
      if (!href) throw new ConflictException('新增章节缺少目录链接');
      return pathOf(href);
    });
    if (JSON.stringify(addedPaths) !== JSON.stringify(nextSnapshot.slice(baseline.length).map((chapter) => chapter.href)))
      throw new ConflictException('新增目录与新增正文不对应');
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
  for (const [name] of old.files) {
    if (changed.has(name) || chapterPaths.has(name) || !next.files.has(name)) continue;
    const before = await old.read(name);
    const after = await next.read(name);
    if (!before.equals(after)) throw new ConflictException('已有共享资源发生变化，不能自动合并');
  }
  let writtenBytes = 0;
  const boundedStream = (entry: unzipper.File) => {
    const source = entry.stream();
    const guard = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        writtenBytes += chunk.length;
        if (writtenBytes > 256 * 1024 * 1024) callback(new ConflictException('追更文件解压体积超过限制'));
        else callback(null, chunk);
      },
    });
    source.once('error', (error) => guard.destroy(error));
    guard.once('close', () => source.destroy());
    return source.pipe(guard);
  };
  const entries: ZipRewriteEntry[] = [{ name: 'mimetype', source: Buffer.from('application/epub+zip'), store: true }];
  for (const [name, entry] of old.files) {
    if (name !== 'mimetype') entries.push({ name, source: changed.get(name) ?? (() => boundedStream(entry)) });
  }
  for (const [name, entry] of next.files) if (!old.files.has(name)) entries.push({ name, source: () => boundedStream(entry) });
  await writeZipArchive(output, entries);
  await assertSourceEpub(output);
  return [...baseline, ...nextSnapshot.slice(baseline.length)];
}
