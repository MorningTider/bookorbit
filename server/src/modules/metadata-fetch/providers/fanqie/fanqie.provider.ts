import { Injectable, Logger, BadGatewayException } from '@nestjs/common';
import { MetadataProviderKey, fanqieTitleMatch, fanqieTitleParts, type MetadataCandidate } from '@bookorbit/types';
import { ProviderConfigService } from '../../../metadata-preferences/provider-config.service';
import { fetchWithThrottle } from '../../fetch-with-throttle';
import { sanitizeLogValue } from '../../../../common/utils/log-sanitize.utils';
import { fanqieSearchUrl, mapFanqieResults } from '../../../../common/utils/fanqie-search';
export { mapFanqieResults };
import type { MetadataProvider } from '../metadata-provider';
import type { MetadataSearchParams } from '../metadata-search-params';

@Injectable()
export class FanqieProvider implements MetadataProvider {
  readonly key = MetadataProviderKey.FANQIE;
  readonly label = '番茄小说';
  readonly identifiable = false;
  readonly coverShape = 'portrait' as const;
  private readonly logger = new Logger(FanqieProvider.name);
  constructor(private readonly config: ProviderConfigService) {}
  async search(params: MetadataSearchParams): Promise<MetadataCandidate[]> {
    if (!(await this.config.getConfig()).fanqie.enabled) return [];
    const query = (params.isbn?.trim() || [params.title, params.author].filter(Boolean).join(' ')).trim().slice(0, 200);
    if (!query) return [];
    const startedAt = Date.now();
    this.logger.log('[metadata.fanqie] [start] - Fanqie search started');
    try {
      const signal = params.signal ? AbortSignal.any([params.signal, AbortSignal.timeout(10000)]) : AbortSignal.timeout(10000);
      const lookup = async (title: string) => {
        const endpoint = fanqieSearchUrl(title);
        const response = await fetchWithThrottle(endpoint, { signal, headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' } });
        if (!response.ok) throw new BadGatewayException(`番茄访问失败 (HTTP ${response.status})`);
        return mapFanqieResults(await response.json());
      };
      const result = await lookup(query);
      if (params.sourceBrowse) {
        const score = (book: MetadataCandidate) => fanqieTitleMatch(book, query).score;
        const parts = fanqieTitleParts(query);
        if (parts.length === 2 && !result.some((book) => fanqieTitleMatch(book, query).exact)) {
          const additional = await Promise.allSettled([...new Set(parts)].map(lookup));
          const ids = new Set(result.map((book) => book.providerId));
          for (const page of additional) {
            if (page.status !== 'fulfilled') continue;
            for (const book of page.value) {
              if (ids.has(book.providerId) || !score(book)) continue;
              ids.add(book.providerId);
              result.push(book);
            }
          }
        }
        result.sort((a, b) => score(b) - score(a)).splice(20);
      }
      this.logger.log(`[metadata.fanqie] [end] durationMs=${Date.now() - startedAt} count=${result.length} - Fanqie search completed`);
      return result;
    } catch (error) {
      this.logger.warn(
        `[metadata.fanqie] [fail] durationMs=${Date.now() - startedAt} errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error))}" - Fanqie search failed`,
      );
      throw error;
    }
  }
}
