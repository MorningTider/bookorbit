import { Injectable, type OnModuleInit } from '@nestjs/common';
import { followReviewDetail, Permission, type JobActionKind, type JobStatus, type JobSubject } from '@bookorbit/types';
import type { RequestUser } from '../../common/types/request-user';
import type { JobSource, JobViewer, SourceActionResult, SourceCountQuery, SourceListQuery, SourceRow } from '../jobs/job-source';
import { JobSourceRegistry } from '../jobs/job-source.registry';
import { JobChangesService } from '../jobs/job-changes.service';
import { BookJobSubjects } from '../book/book-job-subjects.service';
import { BookFollowRepository } from './book-follow.repository';

interface FollowJobRow extends SourceRow {
  job: Awaited<ReturnType<BookFollowRepository['pageForJobs']>>[number]['job'];
}

@Injectable()
export class BookFollowJobSource implements JobSource<FollowJobRow>, OnModuleInit {
  readonly type = 'book-follow' as const;
  readonly failedWindowMs = 7 * 24 * 3600000;
  constructor(
    private readonly registry: JobSourceRegistry,
    private readonly repository: BookFollowRepository,
    private readonly subjects: BookJobSubjects,
    private readonly changes: JobChangesService,
  ) {}
  onModuleInit() {
    this.registry.register(this);
  }
  access(user: RequestUser) {
    return {
      own:
        user.active &&
        (user.isSuperuser ||
          [Permission.LibraryUpload, Permission.BookRequestSelfFulfill, Permission.LibraryEditMetadata].every((permission) =>
            user.permissions.includes(permission),
          )),
      all: user.active && (user.isSuperuser || user.permissions.includes(Permission.ManageAppSettings)),
    };
  }
  async list(query: SourceListQuery): Promise<FollowJobRow[]> {
    return (await this.repository.pageForJobs(query)).map(({ job, key, name }) => {
      const review = job.status === 'needs-you' ? followReviewDetail(job.error) : null;
      return {
        nativeId: String(job.id),
        key,
        job,
        item: {
          kind: job.operation,
          shape: 'job',
          status: job.status as JobStatus,
          reason: job.status === 'needs-you' ? (review?.reason ?? 'review') : job.status === 'failed' ? 'failed' : null,
          phase: job.status === 'running' ? job.phase : null,
          done: job.done,
          total: job.total,
          percent: null,
          position: null,
          requester: { id: job.userId, name },
          cost: null,
          createdAt: job.createdAt.toISOString(),
          startedAt: null,
          pausedAt: null,
          finishedAt: ['completed', 'failed', 'needs-you', 'cancelled'].includes(job.status) ? job.updatedAt.toISOString() : null,
          extra: review?.position
            ? { chapterPosition: review.position, ...(review.expected ? { expectedLength: review.expected, actualLength: review.actual } : {}) }
            : null,
        },
      };
    });
  }
  counts(query: SourceCountQuery) {
    return this.repository.countForJobs(query);
  }
  async describe(rows: FollowJobRow[], viewer: JobViewer) {
    const books = await this.subjects.describe(
      rows.map((row) => row.job.bookId),
      { user: viewer.user, manages: viewer.access.all },
    );
    const result = new Map<string, JobSubject>();
    for (const row of rows) {
      const book = books.get(row.job.bookId);
      if (book) result.set(row.nativeId, book);
    }
    return result;
  }
  actions(row: FollowJobRow, viewer: JobViewer): { actions: JobActionKind[]; note: string | null } {
    return {
      actions:
        viewer.user.id === row.job.userId && viewer.access.own && ['queued', 'running'].includes(row.job.status) && row.job.phase !== 'committing'
          ? ['cancel']
          : [],
      note: null,
    };
  }
  async act(action: JobActionKind, ids: string[], viewer: JobViewer): Promise<SourceActionResult[]> {
    const results: SourceActionResult[] = [];
    for (const id of ids) {
      if (action !== 'cancel' || !viewer.access.own || !/^[1-9]\d{0,9}$/.test(id)) {
        results.push({ id, outcome: 'refused', status: null });
        continue;
      }
      const job = await this.repository.cancel(Number(id), viewer.user.id);
      if (job) this.changes.notify({ type: this.type, ownerId: viewer.user.id, state: true });
      results.push({ id, outcome: job ? 'done' : 'skipped', status: job ? (job.status as JobStatus) : null });
    }
    return results;
  }
}
