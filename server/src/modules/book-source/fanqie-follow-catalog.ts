import { BadGatewayException, Injectable, Logger } from '@nestjs/common';
import { load } from 'cheerio';
import { fanqieCover } from '../../common/utils/fanqie-cover';
import { MetadataProviderKey, type MetadataCandidate, type FollowCatalog, type FollowChapter } from '@bookorbit/types';
import { safeFetch } from '../../common/utils/safe-fetch';
import { readBoundedText } from '../../common/utils/bounded-response';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { tomatoBookId } from './tomato-protocol';

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new BadGatewayException('番茄目录结构已变化');
  return value as Record<string, unknown>;
}

function initialState(script: string): Record<string, unknown> {
  const marker = 'window.__INITIAL_STATE__=';
  const start = script.indexOf(marker);
  if (start < 0) throw new BadGatewayException('番茄未返回目录');
  const input = script.slice(start + marker.length).trimStart();
  let depth = 0;
  let quoted = false;
  let escaped = false;
  for (let i = 0; i < input.length; i++) {
    const char = input[i];
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === '{' || char === '[') depth++;
    else if (char === '}' || char === ']') {
      if (--depth === 0) {
        try {
          return record(JSON.parse(input.slice(0, i + 1)));
        } catch {
          throw new BadGatewayException('番茄目录数据无效');
        }
      }
    } else if (depth === 0 && !/\s/.test(char!)) break;
  }
  throw new BadGatewayException('番茄目录数据不完整');
}

function fanqiePage(html: string, sourceBookId: string) {
  tomatoBookId(sourceBookId);
  const $ = load(html);
  const scripts = $('script')
    .toArray()
    .filter((node) => $(node).text().includes('window.__INITIAL_STATE__='));
  if (scripts.length !== 1) throw new BadGatewayException('番茄目录数据缺失或重复');
  const page = record(initialState($(scripts[0]!).text()).page);
  if (page.bookId !== sourceBookId || typeof page.bookName !== 'string' || !page.bookName.trim())
    throw new BadGatewayException('番茄目录与书籍不匹配');
  const labels = $('.info-label-yellow')
    .toArray()
    .map((node) => $(node).text().trim());
  const known = new Set(labels.filter((label) => label === '已完结' || label === '连载中'));
  const statusEvidence = known.size === 1 ? [...known][0]! : null;

  return { page, title: page.bookName.trim(), statusEvidence };
}

function categoryNames(value: unknown): string[] {
  if (typeof value !== 'string' || value.length > 65536) return [];
  try {
    const items: unknown = JSON.parse(value);
    if (!Array.isArray(items)) return [];
    const names: string[] = [];
    for (const item of items.slice(0, 12)) {
      if (item && typeof item.Name === 'string' && item.Name.trim() && item.Name.length <= 40) names.push(item.Name.trim());
    }
    return [...new Set(names)];
  } catch {
    return [];
  }
}

export function parseFanqiePreview(html: string, sourceBookId: string): MetadataCandidate {
  const { page, title, statusEvidence } = fanqiePage(html, sourceBookId);
  const count = (v: unknown) => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : undefined);
  const genres = categoryNames(page.categoryV2);
  return {
    provider: MetadataProviderKey.FANQIE,
    providerId: sourceBookId,
    title: title.slice(0, 500),
    authors: typeof page.author === 'string' ? [page.author.slice(0, 200)] : [],
    description: typeof page.abstract === 'string' ? page.abstract.slice(0, 5000) : undefined,
    genres,
    coverUrl: fanqieCover(page.thumbUrl),
    sourceUrl: `https://fanqienovel.com/page/${sourceBookId}`,
    language: 'zh',
    fanqie: {
      status: statusEvidence === '已完结' ? 'completed' : statusEvidence === '连载中' ? 'ongoing' : undefined,
      words: count(page.wordNumber),
      readers: count(page.readCount),
      chapterCount: count(page.chapterTotal),
      latestChapter: typeof page.lastChapterTitle === 'string' ? page.lastChapterTitle.slice(0, 300) : undefined,
    },
  };
}

export function parseFanqieFollowCatalog(html: string, sourceBookId: string): FollowCatalog {
  const { page, title, statusEvidence } = fanqiePage(html, sourceBookId);
  if (page.hasFetchDirectory !== true || !Array.isArray(page.chapterListWithVolume) || page.chapterListWithVolume.length > 1000)
    throw new BadGatewayException('番茄目录不完整');
  const chapters: FollowCatalog['chapters'] = [];
  const ids = new Set<string>();
  let restrictedChapters = 0;
  for (const volume of page.chapterListWithVolume) {
    if (!Array.isArray(volume)) throw new BadGatewayException('番茄卷目录无效');
    for (const raw of volume) {
      const chapter = record(raw);
      if (typeof chapter.itemId !== 'string' || !/^[1-9]\d{0,24}$/.test(chapter.itemId) || ids.has(chapter.itemId))
        throw new BadGatewayException('番茄章节编号无效或重复');
      if (typeof chapter.title !== 'string' || !chapter.title.trim() || chapter.title.length > 1000)
        throw new BadGatewayException('番茄章节标题无效');
      ids.add(chapter.itemId);
      if (ids.size > 10000) throw new BadGatewayException('番茄目录超过10000章');
      const restricted =
        chapter.needPay !== 0 || typeof chapter.isChapterLock !== 'boolean' || chapter.isPaidPublication !== false || chapter.isPaidStory !== false;
      if (restricted) restrictedChapters++;
      chapters.push({
        id: chapter.itemId,
        title: chapter.title.trim(),
        ...(restricted ? { restricted: true } : {}),
        ...(chapter.isChapterLock === true ? { webReaderLocked: true } : {}),
      });
    }
  }
  if (!chapters.length || page.chapterTotal !== chapters.length) throw new BadGatewayException('番茄目录数量不完整');
  if (statusEvidence === '已完结') {
    const last = chapters[chapters.length - 1]!;
    const lastId = [page.lastChapterItemId, page.lastChapterId, page.lastItemId].find(
      (value): value is string => typeof value === 'string' && /^[1-9]\d*$/.test(value),
    );
    const titleKey = (value: string) => value.normalize('NFC').replace(/\s+/gu, '');
    const lastTitle = typeof page.lastChapterTitle === 'string' ? titleKey(page.lastChapterTitle) : '';
    if (lastId ? lastId !== last.id : lastTitle && lastTitle !== titleKey(last.title))
      throw new BadGatewayException('番茄完结信息与末章不一致，稍后重新检查');
  }
  return {
    provider: 'fanqie',
    sourceBookId,
    title,
    status: statusEvidence === '已完结' ? 'completed' : statusEvidence === '连载中' ? 'ongoing' : 'unknown',
    statusEvidence,
    chapters,
    restrictedChapters,
  };
}

export function parseFanqieChapterWordCount(html: string, sourceBookId: string, chapter: FollowChapter): number {
  const $ = load(html);
  const script = $('script')
    .toArray()
    .filter((node) => $(node).text().includes('window.__INITIAL_STATE__='));
  if (script.length !== 1) throw new BadGatewayException('章节访问状态无法确认');
  const data = record(record(initialState($(script[0]!).text()).reader).chapterData);
  if (data.bookId !== sourceBookId || data.itemId !== chapter.id || typeof data.title !== 'string' || data.title.trim() !== chapter.title.trim())
    throw new BadGatewayException('章节访问信息与来源不匹配');
  if (data.needPay !== 0 || data.isPaidPublication !== false || data.isPaidStory !== false || typeof data.isChapterLock !== 'boolean')
    throw new BadGatewayException('新增章节需要额外访问权限，未更新原文件');
  const expected = Number(data.chapterWordNumber);
  if (!/^\d+$/.test(String(data.chapterWordNumber)) || !Number.isSafeInteger(expected) || expected < 1 || expected > 2000000)
    throw new BadGatewayException('新增章节字数无法确认，未更新原文件');
  return expected;
}

@Injectable()
export class FanqieFollowCatalog {
  private readonly logger = new Logger(FanqieFollowCatalog.name);
  async chapterWordCount(sourceBookId: string, chapter: FollowChapter, signal: AbortSignal): Promise<number> {
    tomatoBookId(sourceBookId);
    if (!/^[1-9]\d{0,24}$/.test(chapter.id)) throw new BadGatewayException('番茄章节编号无效');
    const started = Date.now();
    this.logger.log(`[book_source.chapter_access] [start] sourceBookId=${sourceBookId} chapterId=${chapter.id} - chapter access check started`);
    try {
      const response = await safeFetch(
        `https://fanqienovel.com/reader/${chapter.id}`,
        {
          redirect: 'error',
          signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
          headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'text/html' },
        },
        { pinResolvedAddress: true },
      );
      if (!response.ok) throw new BadGatewayException(`章节访问检查失败 (HTTP ${response.status})`);
      const wordCount = parseFanqieChapterWordCount(await readBoundedText(response, 4 * 1024 * 1024), sourceBookId, chapter);
      this.logger.log(
        `[book_source.chapter_access] [end] sourceBookId=${sourceBookId} chapterId=${chapter.id} durationMs=${Date.now() - started} wordCount=${wordCount} - chapter access check ended`,
      );
      return wordCount;
    } catch (error) {
      this.logger.warn(
        `[book_source.chapter_access] [fail] sourceBookId=${sourceBookId} chapterId=${chapter.id} durationMs=${Date.now() - started} errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error))}" - chapter access check failed`,
      );
      throw error;
    }
  }

  async fetch(sourceBookId: string, signal: AbortSignal): Promise<FollowCatalog> {
    return parseFanqieFollowCatalog(await this.page(sourceBookId, signal), sourceBookId);
  }

  async preview(sourceBookId: string, signal: AbortSignal) {
    return parseFanqiePreview(await this.page(sourceBookId, signal), sourceBookId);
  }

  private async page(sourceBookId: string, signal: AbortSignal) {
    tomatoBookId(sourceBookId);
    const response = await safeFetch(
      `https://fanqienovel.com/page/${sourceBookId}`,
      {
        redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'text/html' },
      },
      { pinResolvedAddress: true },
    );
    if (!response.ok) throw new BadGatewayException(`番茄目录访问失败 (HTTP ${response.status})`);
    return readBoundedText(response, 4 * 1024 * 1024);
  }
}
