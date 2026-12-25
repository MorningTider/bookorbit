import { BadGatewayException, Injectable, Logger } from '@nestjs/common';
import type { NovelSource, SourceCatalogPage, SourceHealthResult, SourceHealthState, SourceSearchPage } from '@bookorbit/types';
import type { RequestUser } from '../../common/types/request-user';
import { readBoundedText } from '../../common/utils/bounded-response';
import { fanqieSearchUrl, mapFanqieResults } from '../../common/utils/fanqie-search';
import { safeFetch } from '../../common/utils/safe-fetch';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { DownloadSourcePolicy } from './download-source-policy.service';
import type { SourceCatalogParams, SourceSearchPageQuery } from './dto/source-discovery.dto';
import { FanqieFollowCatalog } from './fanqie-follow-catalog';
import { GithubSourceService } from './github-source.service';
import { QidianChapterSource, qidianBookId } from './qidian-chapter-source';
import { tomatoBookId } from './tomato-protocol';
import { TomatoRuntimeService } from './tomato-runtime.service';

const PAGE_SIZE = 40;

@Injectable()
export class SourceDiscoveryService {
  private readonly logger = new Logger(SourceDiscoveryService.name);
  private readonly checks = new Map<NovelSource, { until: number; pending: Promise<SourceHealthResult> }>();

  constructor(
    private readonly policy: DownloadSourcePolicy,
    private readonly fanqie: FanqieFollowCatalog,
    private readonly qidian: QidianChapterSource,
    private readonly github: GithubSourceService,
    private readonly tomato: TomatoRuntimeService,
  ) {}

  async catalog({ source, bookId }: SourceCatalogParams, offset: number, user: RequestUser): Promise<SourceCatalogPage> {
    if (source === 'fanqie') tomatoBookId(bookId);
    else qidianBookId(bookId);
    await this.policy.assertEnabled(source);
    const signal = AbortSignal.timeout(12000);
    return this.request('catalog', user, source, async () => {
      if (source === 'qidian') {
        const { title, chapters, excludedChapters } = await this.qidian.catalog(bookId, signal);
        return {
          title,
          offset,
          total: chapters.length + excludedChapters,
          excluded: excludedChapters,
          webLocked: 0,
          nextOffset: offset + PAGE_SIZE < chapters.length ? offset + PAGE_SIZE : null,
          chapters: chapters.slice(offset, offset + PAGE_SIZE).map(({ id, title }) => ({
            id,
            title,
            access: 'public' as const,
            sampleUrl: `https://m.qidian.com/chapter/${bookId}/${id}/`,
          })),
        };
      }

      const { title, chapters, restrictedChapters } = await this.fanqie.fetch(bookId, signal);
      return {
        title,
        offset,
        total: chapters.length,
        excluded: restrictedChapters,
        webLocked: chapters.filter((row) => !row.restricted && row.webReaderLocked).length,
        nextOffset: offset + PAGE_SIZE < chapters.length ? offset + PAGE_SIZE : null,
        chapters: chapters.slice(offset, offset + PAGE_SIZE).map(({ id, title, restricted, webReaderLocked }) => ({
          id,
          title,
          access: restricted ? ('restricted' as const) : webReaderLocked ? ('web-locked' as const) : ('public' as const),
          ...(!restricted && !webReaderLocked ? { sampleUrl: `https://fanqienovel.com/reader/${id}` } : {}),
        })),
      };
    });
  }

  async more({ query, offset }: SourceSearchPageQuery, user: RequestUser): Promise<SourceSearchPage> {
    await this.policy.assertEnabled('fanqie');
    return this.request('search_more', user, 'fanqie', async () => {
      const items = await this.fanqiePage(query.trim(), offset);
      return { items, nextOffset: items.length === 10 && offset < 40 ? offset + 10 : null };
    });
  }

  async health(user: RequestUser): Promise<SourceHealthResult[]> {
    const [fanqie, qidian, github] = await Promise.all([this.check('fanqie', user), this.check('qidian', user), this.github.status()]);
    return [
      fanqie,
      qidian,
      {
        source: 'github',
        durationMs: 0,
        state: !github.enabled ? 'disabled' : github.configured ? 'available' : 'unconfigured',
      },
    ];
  }

  private async check(source: NovelSource, user: RequestUser): Promise<SourceHealthResult> {
    if (!(await this.policy.enabled(source))) return { source, state: 'disabled', durationMs: 0 };
    const cached = this.checks.get(source);
    if (cached && cached.until > Date.now()) return cached.pending;
    const pending = this.probe(source, user);
    this.checks.set(source, { until: Date.now() + 30000, pending });
    return pending;
  }

  private async probe(source: NovelSource, user: RequestUser): Promise<SourceHealthResult> {
    const started = Date.now();
    const connectivity = this.request('health', user, source, async () => {
      if (source === 'fanqie') await this.fanqiePage('小说', 0);
      else {
        const page = await this.read('https://m.qidian.com/so/%E5%B0%8F%E8%AF%B4.html');
        if (!/data-bid=|name=["']kw["']/.test(page)) throw new BadGatewayException('起点搜索未返回有效页面');
      }
      return 'available' as const;
    }).catch(() => 'unavailable' as const);
    const downloader: SourceHealthState | undefined = source === 'fanqie' ? await this.tomato.binaryHealth() : undefined;
    return { source, state: await connectivity, durationMs: Date.now() - started, ...(downloader ? { downloader } : {}) };
  }

  private async fanqiePage(query: string, offset: number) {
    const body = await this.read(fanqieSearchUrl(query, offset).href);
    return mapFanqieResults(JSON.parse(body));
  }

  private async read(url: string) {
    const response = await safeFetch(
      url,
      { redirect: 'error', signal: AbortSignal.timeout(10000), headers: { 'User-Agent': 'Mozilla/5.0' } },
      { pinResolvedAddress: true },
    );
    if (!response.ok) throw new BadGatewayException(`书源访问失败 (HTTP ${response.status})`);
    return readBoundedText(response, 2 * 1024 * 1024);
  }

  private async request<T>(action: 'catalog' | 'search_more' | 'health', user: RequestUser, source: NovelSource, run: () => Promise<T>) {
    const started = Date.now();
    const event = `[book_source.${action}]`;
    const fields = `userId=${user.id} source=${source}`;
    this.logger.log(`${event} [start] ${fields} - source request started`);
    try {
      const result = await run();
      this.logger.log(`${event} [end] ${fields} durationMs=${Date.now() - started} success=true - source request completed`);
      return result;
    } catch (error) {
      const reason = error instanceof BadGatewayException ? error.message : '书源暂时无法访问，请稍后重试';
      this.logger.warn(
        `${event} [fail] ${fields} durationMs=${Date.now() - started} errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(reason)}" - source request failed`,
      );
      throw new BadGatewayException(reason);
    }
  }
}
