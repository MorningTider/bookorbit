import { BadGatewayException, Injectable } from '@nestjs/common';
import { load } from 'cheerio';
import type { FollowCatalog } from '@bookorbit/types';
import { safeFetch } from '../../common/utils/safe-fetch';
import { readBoundedText } from '../../common/utils/bounded-response';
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

export function parseFanqieFollowCatalog(html: string, sourceBookId: string): FollowCatalog {
  tomatoBookId(sourceBookId);
  const $ = load(html);
  const scripts = $('script')
    .toArray()
    .filter((node) => $(node).text().includes('window.__INITIAL_STATE__='));
  if (scripts.length !== 1) throw new BadGatewayException('番茄目录数据缺失或重复');
  const page = record(initialState($(scripts[0]!).text()).page);
  if (page.bookId !== sourceBookId || typeof page.bookName !== 'string' || !page.bookName.trim())
    throw new BadGatewayException('番茄目录与书籍不匹配');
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
        chapter.needPay !== 0 || chapter.isChapterLock !== false || chapter.isPaidPublication !== false || chapter.isPaidStory !== false;
      if (restricted) restrictedChapters++;
      chapters.push({ id: chapter.itemId, title: chapter.title.trim(), ...(restricted ? { restricted: true } : {}) });
    }
  }
  if (!chapters.length || page.chapterTotal !== chapters.length) throw new BadGatewayException('番茄目录数量不完整');
  const labels = $('.info-label-yellow')
    .toArray()
    .map((node) => $(node).text().trim());
  const known = new Set(labels.filter((label) => label === '已完结' || label === '连载中'));
  const statusEvidence = known.size === 1 ? [...known][0]! : null;
  return {
    provider: 'fanqie',
    sourceBookId,
    title: page.bookName.trim(),
    status: statusEvidence === '已完结' ? 'completed' : statusEvidence === '连载中' ? 'ongoing' : 'unknown',
    statusEvidence,
    chapters,
    restrictedChapters,
  };
}

@Injectable()
export class FanqieFollowCatalog {
  async fetch(sourceBookId: string, signal: AbortSignal): Promise<FollowCatalog> {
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
    return parseFanqieFollowCatalog(await readBoundedText(response, 4 * 1024 * 1024), sourceBookId);
  }
}
