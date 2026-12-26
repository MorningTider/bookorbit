import { Injectable, Logger } from '@nestjs/common';
import type { RequestUser } from '../../common/types/request-user';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { LibraryService } from '../library/library.service';
import { BookFollowRepository } from './book-follow.repository';
import { FanqieFollowCatalog } from './fanqie-follow-catalog';
import { DownloadSourcePolicy } from './download-source-policy.service';
import type { SourceAliasQuery } from './dto/source-alias-query.dto';
import type { BookSourceAliasHint, BookSourceAliasHints, MetadataCandidate } from '@bookorbit/types';
@Injectable()
export class BookSourceAliasService {
  private readonly logger = new Logger(BookSourceAliasService.name);
  constructor(
    private readonly libraries: LibraryService,
    private readonly repository: BookFollowRepository,
    private readonly catalog: FanqieFollowCatalog,
    private readonly policy: DownloadSourcePolicy,
  ) {}
  private readonly previews = new Map<string, { until: number; result: Promise<MetadataCandidate> }>();

  async preview(sourceBookId: string, user: RequestUser) {
    await this.policy.assertEnabled('fanqie');
    const started = Date.now();
    const cached = this.previews.get(sourceBookId);
    if (cached && cached.until > started) return cached.result;
    this.logger.log(`[book_source.preview] [start] userId=${user.id} sourceBookId=${sourceBookId} - source preview started`);
    const result = this.catalog.preview(sourceBookId, AbortSignal.timeout(12000));
    if (this.previews.size >= 64) this.previews.delete(this.previews.keys().next().value!);
    this.previews.set(sourceBookId, { until: started + 300000, result });
    try {
      const book = await result;
      this.logger.log(
        `[book_source.preview] [end] userId=${user.id} sourceBookId=${sourceBookId} durationMs=${Date.now() - started} found=true - source preview fetched`,
      );
      return book;
    } catch (error) {
      if (this.previews.get(sourceBookId)?.result === result) this.previews.delete(sourceBookId);
      this.logger.warn(
        `[book_source.preview] [fail] userId=${user.id} sourceBookId=${sourceBookId} durationMs=${Date.now() - started} errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error))}" - source preview failed`,
      );
      throw error;
    }
  }

  async find(query: SourceAliasQuery, user: RequestUser): Promise<BookSourceAliasHints> {
    await this.libraries.verifyAccessLevel(user, query.libraryId, 'editor');
    await this.policy.assertEnabled('fanqie');
    const title = query.title.trim();
    if (!title) return { hints: [] };
    const started = Date.now();
    this.logger.log(`[book_source.alias] [start] userId=${user.id} libraryId=${query.libraryId} - source alias lookup started`);
    try {
      const candidates = await this.repository.sourceIdentitiesByTitle(query.libraryId, title, user);
      const hints: BookSourceAliasHint[] = [];
      const signal = AbortSignal.timeout(12000);
      for (const item of candidates) {
        const value = await this.catalog.fetch(item.sourceBookId, signal);
        if (value.title !== title) hints.push({ sourceBookId: item.sourceBookId, title: value.title });
      }
      this.logger.log(
        `[book_source.alias] [end] userId=${user.id} libraryId=${query.libraryId} durationMs=${Date.now() - started} matches=${hints.length} - source alias lookup ended`,
      );
      return { hints };
    } catch (error) {
      this.logger.warn(
        `[book_source.alias] [fail] userId=${user.id} libraryId=${query.libraryId} durationMs=${Date.now() - started} errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error))}" - alias lookup failed`,
      );
      throw error;
    }
  }
}
