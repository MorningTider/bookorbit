import { BadRequestException, ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { Permission, type BookSourceBulkRequest, type BookSourceBulkResult } from '@bookorbit/types';
import type { RequestUser } from '../../common/types/request-user';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { BookService } from '../book/book.service';
import { BookSourceJobService } from './book-source-job.service';
import { BookSourceJobRepository } from './book-source-job.repository';
import { TomatoRuntimeService } from './tomato-runtime.service';

@Injectable()
export class BookSourceBulkService {
  private readonly logger = new Logger(BookSourceBulkService.name);
  constructor(
    private readonly jobs: BookSourceJobService,
    private readonly books: BookService,
    private readonly repository: BookSourceJobRepository,
    private readonly tomato: TomatoRuntimeService,
  ) {}

  async run(dto: BookSourceBulkRequest, user: RequestUser): Promise<BookSourceBulkResult> {
    const started = Date.now();
    if (!user.active) throw new ForbiddenException();
    const deletesBooks = dto.action === 'delete-books' || dto.action === 'delete-both';
    if (deletesBooks && !user.isSuperuser && !user.permissions.includes(Permission.LibraryDeleteBooks)) throw new ForbiddenException();
    if (dto.action !== 'retry' && !dto.confirmed) throw new BadRequestException('请确认删除范围后执行');
    this.logger.log(`[book_source.bulk] [start] userId=${user.id} action=${dto.action} count=${dto.ids.length} - bulk action started`);
    const results: BookSourceBulkResult['results'] = [];
    const deletedBooks = new Set<number>();
    for (const id of dto.ids) {
      try {
        const job = await this.jobs.get(id, user);
        if (dto.action === 'retry') {
          if (!['failed', 'cancelled'].includes(job.status) || !job.retryable) {
            results.push({ id, outcome: 'skipped', reason: 'not-retryable' });
            continue;
          }
          await this.jobs.retry(id, user);
        } else {
          if (!['completed', 'failed', 'cancelled'].includes(job.status)) {
            results.push({ id, outcome: 'skipped', reason: 'active-task' });
            continue;
          }
          if (deletesBooks && job.resultBookId && !deletedBooks.has(job.resultBookId)) {
            await this.books.verifyBookAccess(job.resultBookId, user, 'editor');
            await this.books.deleteBooks([job.resultBookId], user);
            deletedBooks.add(job.resultBookId);
          }
          let cacheRetained = false;
          if (deletesBooks && !job.source && /^\d{10,25}$/.test(job.sourceBookId)) {
            cacheRetained =
              (await this.repository.hasOtherCacheConsumers(id, job.sourceBookId)) || !(await this.tomato.removeResumeCache(job.sourceBookId));
          }
          if (dto.action === 'delete-records' || dto.action === 'delete-both') await this.jobs.remove(id, user);
          else if (!job.resultBookId) {
            results.push({ id, outcome: 'skipped', reason: 'no-imported-book' });
            continue;
          }
          if (cacheRetained) {
            results.push({ id, outcome: 'completed', reason: 'shared-cache-retained' });
            continue;
          }
        }
        results.push({ id, outcome: 'completed' });
      } catch (error) {
        const message = error instanceof Error ? error.message : '操作失败';
        this.logger.warn(
          `[book_source.bulk] [fail] userId=${user.id} jobId=${id} action=${dto.action} durationMs=${Date.now() - started} errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(message)}" - item failed`,
        );
        results.push({ id, outcome: 'failed', message });
      }
    }
    this.logger.log(
      `[book_source.bulk] [end] userId=${user.id} action=${dto.action} durationMs=${Date.now() - started} completed=${results.filter((r) => r.outcome === 'completed').length} - bulk action ended`,
    );
    return { results };
  }
}
