import { BadGatewayException } from '@nestjs/common';
import * as unzipper from 'unzipper';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { stat } from 'node:fs/promises';
import { posix } from 'node:path';
import { createHash } from 'node:crypto';
import { load, type CheerioAPI } from 'cheerio';
import { isGeneratedVolumePage } from './epub-xhtml.utils';

const MAX_XML_BYTES = 1024 * 1024;
const parser = new XMLParser({ ignoreAttributes: false, processEntities: false });

interface ChapterChecks {
  expectedChapters?: number;
  signal?: AbortSignal;
}

// Allow already compressed media to grow with the book while bounding decompression of small archives.
export function epubExpansionBudget(archiveBytes: number, baseBytes = 256 * 1024 * 1024): number {
  return Math.min(Number.MAX_SAFE_INTEGER, Math.max(baseBytes, archiveBytes * 8));
}

export async function* checkedEpubChunks(entry: unzipper.File, mismatch: () => Error) {
  let remaining = entry.uncompressedSize;
  const stream = entry.stream();
  try {
    for await (const chunk of stream) {
      const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
      remaining -= data.length;
      if (remaining < 0) throw mismatch();
      yield data;
    }
    if (remaining !== 0) throw mismatch();
  } finally {
    stream.destroy();
  }
}

export async function assertSourceEpub(bytes: Buffer | string, checks?: ChapterChecks): Promise<void> {
  try {
    checks?.signal?.throwIfAborted();
    const budget = epubExpansionBudget(typeof bytes === 'string' ? (await stat(bytes)).size : bytes.length);
    const zip = await (typeof bytes === 'string' ? unzipper.Open.file(bytes) : unzipper.Open.buffer(bytes));
    if (zip.files.length > 10000) throw new BadGatewayException('EPUB 文件数量过多');
    const paths = new Map<string, (typeof zip.files)[number]>();
    let expandedBytes = 0;
    for (const entry of zip.files) {
      const path = entry.path;
      if (path.startsWith('/') || path.includes('\\') || path.split('/').includes('..') || paths.has(path))
        throw new BadGatewayException('EPUB 路径无效或重复');
      paths.set(path, entry);
      expandedBytes += entry.uncompressedSize;
      if (!Number.isSafeInteger(expandedBytes) || expandedBytes > budget) throw new BadGatewayException('EPUB 解压体积过大');
    }
    let actualBytes = 0;
    const read = async (path: string, limit = MAX_XML_BYTES): Promise<string> => {
      const entry = paths.get(path);
      if (!entry || entry.type !== 'File' || entry.uncompressedSize > limit) throw new BadGatewayException('EPUB 结构文件缺失或过大');
      const chunks: Buffer[] = [];
      for await (const data of checkedEpubChunks(entry, () => new BadGatewayException('EPUB 结构文件与声明大小不符'))) {
        checks?.signal?.throwIfAborted();
        actualBytes += data.length;
        if (actualBytes > budget) throw new BadGatewayException('EPUB 结构文件过大');
        chunks.push(data);
      }
      return Buffer.concat(chunks).toString('utf8');
    };
    if ((await read('mimetype')).trim() !== 'application/epub+zip') throw new BadGatewayException('EPUB 类型标识无效');
    const container = await read('META-INF/container.xml');
    if (XMLValidator.validate(container) !== true) throw new BadGatewayException('EPUB 容器 XML 无效');
    const parsed = parser.parse(container) as {
      container?: { rootfiles?: { rootfile?: { '@_full-path'?: string } | { '@_full-path'?: string }[] } };
    };
    const roots = parsed.container?.rootfiles?.rootfile;
    const opfPath = (Array.isArray(roots) ? roots[0] : roots)?.['@_full-path'];
    if (!opfPath || !paths.has(opfPath)) throw new BadGatewayException('EPUB OPF 缺失');
    const opf = await read(opfPath);
    if (XMLValidator.validate(opf) !== true) throw new BadGatewayException('EPUB OPF XML 无效');
    const data = parser.parse(opf) as { package?: { manifest?: { item?: unknown }; spine?: { itemref?: unknown } } };
    const manifest = toItems(data.package?.manifest?.item);
    const spine = toItems(data.package?.spine?.itemref);
    if (!manifest.length || !spine.length) throw new BadGatewayException('EPUB 缺少阅读顺序');
    const ids = new Map<string, string>();
    for (const item of manifest) {
      const id = item['@_id'];
      const href = item['@_href'];
      if (typeof id !== 'string' || ids.has(id) || typeof href !== 'string' || /^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(href))
        throw new BadGatewayException('EPUB 资源无效');
      const resolved = posix.normalize(posix.join(posix.dirname(opfPath), decodeURIComponent(href.split('#')[0]!)));
      if (!paths.has(resolved)) throw new BadGatewayException('EPUB 引用的资源缺失');
      ids.set(id, resolved);
    }
    if (spine.some((item) => typeof item['@_idref'] !== 'string' || !ids.has(item['@_idref']))) throw new BadGatewayException('EPUB 阅读章节缺失');
    if (checks)
      await verifyChapters(
        spine.map((item) => ids.get(item['@_idref'] as string)!),
        read,
        checks,
      );
  } catch (error) {
    checks?.signal?.throwIfAborted();
    if (error instanceof BadGatewayException) throw error;
    throw new BadGatewayException('下载文件不是有效的 EPUB');
  }
}

export function removeHiddenChapterContent($: CheerioAPI) {
  $('script,style,[hidden],nav,template').remove();
  $('[style]')
    .filter((_, el) => /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\s*(?:!important\s*)?(?:;|$)/i.test($(el).attr('style')!))
    .remove();
}

export function chapterBodyText($: CheerioAPI): string {
  $('body h1,body h2,body h3').first().remove();
  return $('body')
    .text()
    .normalize('NFC')
    .replace(/[\s\u200b-\u200d\u2060]/gu, '');
}

export function duplicateChapterPosition(bodies: Map<string, number>, text: string, position: number) {
  if (text.length < 100) return;
  const digest = createHash('sha256').update(text).digest('hex');
  const prior = bodies.get(digest);
  if (!prior) bodies.set(digest, position);
  return prior;
}

async function verifyChapters(paths: string[], read: (path: string, limit: number) => Promise<string>, { expectedChapters, signal }: ChapterChecks) {
  const seen = new Set<string>();
  const bodies = new Map<string, number>();
  let count = 0;
  for (const path of paths) {
    signal?.throwIfAborted();
    if (seen.has(path)) throw new BadGatewayException('EPUB 阅读顺序重复引用同一章，未入库');
    seen.add(path);
    const filename = posix.basename(path);
    if (!/\.x?html?$/i.test(path) && expectedChapters == null) continue;
    if (/^(?:cover|titlepage|nav|toc|table-of-contents)\.x?html?$/i.test(filename)) continue;
    const $ = load(await read(path, expectedChapters == null ? 8 * 1024 * 1024 : 2 * 1024 * 1024));
    removeHiddenChapterContent($);
    const title = $('body h1,body h2,body h3').first().text().trim();
    if ((filename === 'aux_00000.xhtml' && title === '简介') || isGeneratedVolumePage(filename, $, title)) continue;
    const text = chapterBodyText($);
    const illustrated = $('body img[src],body svg,body image,body video').length > 0;
    if (!text && !illustrated) {
      if (expectedChapters == null && title) continue;
      throw new BadGatewayException(`EPUB 第 ${count + 1} 项为空章，未入库`);
    }
    count++;
    if (illustrated) continue;
    const prior = duplicateChapterPosition(bodies, text, count);
    if (prior) throw new BadGatewayException(`EPUB 第 ${prior} 和 ${count} 项正文完全重复，请核对书源，未入库`);
  }
  if (expectedChapters != null && count !== expectedChapters)
    throw new BadGatewayException(`EPUB 章节数量不符，目录 ${expectedChapters} 章，实际 ${count} 章，未入库`);
}

function toItems(value: unknown): Record<string, unknown>[] {
  const items: unknown[] = Array.isArray(value) ? value : value ? [value] : [];
  return items.filter((item): item is Record<string, unknown> => item !== null && typeof item === 'object' && !Array.isArray(item));
}
