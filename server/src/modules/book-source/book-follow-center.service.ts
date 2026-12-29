import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { followReviewDetail, type FollowComparisonPreview, type FollowRun, type MyFollowsPage } from '@bookorbit/types';
import { LibraryScopeService } from '../../common/library-scope/library-scope.service';
import { libraryFilePolicy } from '../../common/services/library-file-policy';
import type { RequestUser } from '../../common/types/request-user';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { BookService } from '../book/book.service';
import { ImportReviewService } from '../import-review/import-review.service';
import { JobChangesService } from '../jobs/job-changes.service';
import { BookFollowCenterRepository } from './book-follow-center.repository';
import { previewFollowTitles } from './book-follow-epub';
import { BookFollowRepository } from './book-follow.repository';
import { requireFollowPermission } from './book-follow.service';
import { DownloadSourcePolicy } from './download-source-policy.service';
import { FanqieFollowCatalog } from './fanqie-follow-catalog';
import type { FollowBatchDto, FollowListDto } from './dto/book-follow-center.dto';

@Injectable()
export class BookFollowCenterService {
  private readonly logger = new Logger(BookFollowCenterService.name);
  constructor(
    private readonly repo: BookFollowCenterRepository,
    private readonly subscriptions: BookFollowRepository,
    private readonly books: BookService,
    private readonly scope: LibraryScopeService,
    private readonly policy: DownloadSourcePolicy,
    private readonly jobs: JobChangesService,
    private readonly catalogs: FanqieFollowCatalog,
    private readonly versions: ImportReviewService,
  ) {}

  async list(user: RequestUser, query: FollowListDto): Promise<MyFollowsPage> {
    const [page, editable, downloadEnabled] = await Promise.all([
      this.repo.list(user, query),
      this.scope.editableIds(user),
      this.policy.enabled('fanqie'),
    ]);
    const writable = new Set(editable);
    const items = page.items.map(({ libraryId, update, ...row }) => ({
      ...row,
      title: row.title || String(row.bookId),
      editable: writable.has(libraryId),
      readOnly: libraryFilePolicy.isReadOnly(libraryId, row.readOnly),
      checkedAt: row.checkedAt?.toISOString() ?? null,
      nextCheckAt: row.nextCheckAt?.toISOString() ?? null,
      update: update ? { ...update, bookId: row.bookId, fileId: row.fileId } : null,
    }));
    return { items, total: page.total, activeJobIds: page.activeJobIds, downloadEnabled };
  }

  async batch(user: RequestUser, dto: FollowBatchDto) {
    requireFollowPermission(user);
    const start = Date.now();
    const keys = `userId=${user.id} action=${dto.action} count=${dto.bookIds.length}`;
    this.logger.log(`[book_follow.batch] [start] ${keys} - updating subscriptions`);
    try {
      if (dto.action === 'enable' || dto.action === 'check') await this.policy.assertEnabled('fanqie');
      const results = await this.repo.batch(user, dto);
      const accepted = results.filter((row) => row.outcome === 'accepted').length;
      if (accepted) this.jobs.notify({ type: 'book-follow', ownerId: user.id, state: true });
      this.logger.log(`[book_follow.batch] [end] ${keys} durationMs=${Date.now() - start} accepted=${accepted} - batch processed`);
      return results;
    } catch (error) {
      this.logger.warn(
        `[book_follow.batch] [fail] ${keys} durationMs=${Date.now() - start} errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(String(error))}" - batch failed`,
      );
      throw error;
    }
  }

  async history(bookId: number, user: RequestUser, page: number): Promise<FollowRun[]> {
    await this.books.verifyBookAccess(bookId, user);
    const rows = await this.repo.history(user.id, bookId, page);
    return rows.map(({ createdAt, startedAt, endedAt, ...row }) => ({
      ...row,
      startedAt: (startedAt ?? createdAt).toISOString(),
      endedAt: endedAt?.toISOString() ?? null,
      durationMs: startedAt && endedAt ? Math.max(0, endedAt.getTime() - startedAt.getTime()) : null,
    }));
  }

  async update(bookId: number, user: RequestUser) {
    await this.books.verifyBookAccess(bookId, user);
    const target = await this.repo.update(user.id, bookId);
    if (!target) throw new NotFoundException('尚无可定位的更新记录');
    return target;
  }

  async compare(bookId: number, user: RequestUser): Promise<FollowComparisonPreview> {
    requireFollowPermission(user);
    await this.books.verifyBookAccess(bookId, user, 'editor');
    await this.policy.assertEnabled('fanqie');
    const follow = await this.subscriptions.get(user.id, bookId);
    if (!follow || follow.provider !== 'fanqie') throw new NotFoundException();
    const file = await this.books.verifyFileAccess(follow.fileId, user);
    if (file.bookId !== bookId || file.format !== 'epub') throw new ConflictException('追更目标已改变');
    const version = await this.versions.fileVersion(file.id, user);
    const localChanged = !follow.chapters.length || version.sha256 !== follow.baselineSha256;
    const titles = localChanged ? await previewFollowTitles(file.absolutePath) : follow.chapters.map((c) => c.title);
    const catalog = await this.catalogs.fetch(follow.sourceBookId, AbortSignal.timeout(15000));
    const source = catalog.chapters;
    const first = titles.findIndex((title, i) => (localChanged ? title !== source[i]?.title : follow.chapters[i].id !== source[i]?.id));
    const length = Math.max(titles.length, source.length);
    const position = Math.min(
      length,
      followReviewDetail(follow.reviewReason)?.position ?? (first >= 0 ? first + 1 : Math.min(titles.length + 1, length)),
    );
    const start = Math.max(0, position - 4);
    const rows: FollowComparisonPreview['rows'] = [];
    for (let i = start; i < Math.min(position + 3, length); i++) {
      const local = titles[i] ?? null;
      const remote = source[i];
      const state = localChanged
        ? 'unverified'
        : !remote
          ? 'missing'
          : !local
            ? 'added'
            : follow.chapters[i].id !== remote.id
              ? 'changed'
              : local === remote.title
                ? 'same'
                : 'renamed';
      rows.push({ position: i + 1, local, source: remote?.title ?? null, state });
    }
    return { position, localCount: titles.length, sourceCount: source.length, sourceTitle: catalog.title, localChanged, rows };
  }
}
