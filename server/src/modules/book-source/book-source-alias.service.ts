import { Injectable, Logger } from '@nestjs/common';
import type { RequestUser } from '../../common/types/request-user';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { LibraryService } from '../library/library.service';
import { BookFollowRepository } from './book-follow.repository';
import { FanqieFollowCatalog } from './fanqie-follow-catalog';
import { DownloadSourcePolicy } from './download-source-policy.service';
import type { SourceAliasQuery } from './dto/source-alias-query.dto';
import type { BookSourceAliasHint, BookSourceAliasHints } from '@bookorbit/types';
@Injectable()
export class BookSourceAliasService {
  private readonly logger = new Logger(BookSourceAliasService.name);
  constructor(
    private readonly libraries: LibraryService,
    private readonly repository: BookFollowRepository,
    private readonly catalog: FanqieFollowCatalog,
    private readonly policy: DownloadSourcePolicy,
  ) {}
  async find(query: SourceAliasQuery, user: RequestUser): Promise<BookSourceAliasHints> {
    await this.libraries.verifyAccessLevel(user, query.libraryId, 'editor');
    await this.policy.assertEnabled('fanqie');
    const started = Date.now();
    this.logger.log(`[book_source.alias] [start] userId=${user.id} libraryId=${query.libraryId} - source alias lookup started`);
    try {
      const candidates = await this.repository.sourceIdentitiesByTitle(query.libraryId, query.title.trim());
      const hints: BookSourceAliasHint[] = [];
      const signal = AbortSignal.timeout(12000);
      for (const item of candidates) {
        const value = await this.catalog.fetch(item.sourceBookId, signal);
        if (value.title !== query.title.trim()) hints.push({ sourceBookId: item.sourceBookId, title: value.title });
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
