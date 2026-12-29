import { Inject, Injectable } from '@nestjs/common';
import type { MyFollowBatchResult, MyFollowOutcome } from '@bookorbit/types';
import { and, count, desc, eq, gt, inArray, isNotNull, or, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { LibraryScopeService } from '../../common/library-scope/library-scope.service';
import { libraryFilePolicy } from '../../common/services/library-file-policy';
import type { RequestUser } from '../../common/types/request-user';
import { accentInsensitiveIlike, buildSearchPattern } from '../../common/utils/accent-insensitive-search.utils';
import { buildContentFilterClauses } from '../../common/utils/content-filter-sql.utils';
import { DB } from '../../db';
import * as schema from '../../db/schema';
import { bookFollows as follows, bookFollowJobs as jobs, books, bookFiles, bookMetadata, libraries, bookImportIdentities } from '../../db/schema';
import { pendingActivation } from './book-follow.repository';
import type { FollowBatchDto, FollowListDto } from './dto/book-follow-center.dto';

const pageSize = 20;
const ownJob = sql`${jobs.userId} = ${follows.userId} and ${jobs.followId} = ${follows.id} and ${jobs.bookId} = ${follows.bookId}`;
const lastJob = sql`(select ${jobs.status} from ${jobs} where ${ownJob} order by ${jobs.id} desc limit 1)`;
const latestUpdate = sql<{
  href: string;
  title: string;
} | null>`(select json_build_object('href',${jobs.firstAddedHref},'title',${jobs.firstAddedTitle}) from ${jobs}
 where ${ownJob} and ${jobs.fileId} = ${follows.fileId} and ${jobs.firstAddedHref} is not null
 and ${follows.chapters}->${jobs.chapterCountBefore}->>'href' = ${jobs.firstAddedHref} order by ${jobs.id} desc limit 1)`;

function filterQuery({ filter, q }: FollowListDto) {
  const term = q?.trim();
  const match = term && buildSearchPattern(term);
  const byState = {
    all: undefined,
    enabled: eq(follows.autoEnabled, true),
    paused: eq(follows.autoEnabled, false),
    completed: sql`coalesce(${follows.statusOverride},${follows.sourceStatus})='completed'`,
    review: isNotNull(follows.reviewReason),
    available: gt(follows.availableChapters, 0),
    failed: sql`${lastJob}='failed'`,
  };
  return and(byState[filter], match ? or(accentInsensitiveIlike(bookMetadata.title, match), eq(follows.sourceBookId, term!)) : undefined);
}

@Injectable()
export class BookFollowCenterRepository {
  constructor(
    @Inject(DB) private readonly db: NodePgDatabase<typeof schema>,
    private readonly scope: LibraryScopeService,
  ) {}

  private visible(user: RequestUser, libraryIds: number[] | null) {
    return and(
      eq(follows.userId, user.id),
      eq(books.status, 'present'),
      libraryIds === null ? undefined : inArray(books.libraryId, libraryIds),
      ...(!user.isSuperuser ? buildContentFilterClauses(user.contentFilters, this.db) : []),
    );
  }

  async list(user: RequestUser, query: FollowListDto) {
    const ids = await this.scope.visibleIdsOrAll(user);
    const visible = this.visible(user, ids);
    // Observe active jobs before the filtered rows so a just-finished task cannot be missed.
    const activeJobs = await this.db
      .select({ id: jobs.id })
      .from(jobs)
      .innerJoin(follows, ownJob)
      .innerJoin(books, eq(books.id, jobs.bookId))
      .where(and(visible, eq(jobs.userId, user.id), inArray(jobs.status, ['queued', 'running'])))
      .limit(20);
    const where = and(visible, filterQuery(query));
    const [counts, items] = await Promise.all([
      this.db
        .select({ total: count() })
        .from(follows)
        .innerJoin(books, eq(books.id, follows.bookId))
        .leftJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
        .where(where),
      this.db
        .select({
          bookId: follows.bookId,
          fileId: follows.fileId,
          title: bookMetadata.title,
          libraryId: books.libraryId,
          libraryName: libraries.name,
          readOnly: libraries.readOnly,
          sourceBookId: follows.sourceBookId,
          sourceStatus: follows.sourceStatus,
          statusOverride: follows.statusOverride,
          autoEnabled: follows.autoEnabled,
          activateAfterCheck: pendingActivation,
          intervalHours: follows.intervalHours,
          checkedAt: follows.checkedAt,
          nextCheckAt: follows.nextCheckAt,
          chapterCount: sql<number>`jsonb_array_length(${follows.chapters})`,
          availableChapters: follows.availableChapters,
          reviewReason: follows.reviewReason,
          lastJobStatus: sql<string | null>`${lastJob}`,
          lastError: sql<string | null>`(select ${jobs.error} from ${jobs} where ${ownJob} order by ${jobs.id} desc limit 1)`,
          update: latestUpdate,
        })
        .from(follows)
        .innerJoin(books, eq(books.id, follows.bookId))
        .innerJoin(libraries, eq(libraries.id, books.libraryId))
        .leftJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
        .where(where)
        .orderBy(desc(follows.updatedAt), desc(follows.id))
        .limit(pageSize)
        .offset((query.page - 1) * pageSize),
    ]);
    return { items, total: counts[0].total, activeJobIds: activeJobs.map((job) => job.id) };
  }

  async history(userId: number, bookId: number, page: number) {
    return this.db
      .select({
        id: jobs.id,
        operation: jobs.operation,
        result: sql<string>`coalesce(${jobs.result},${jobs.status})`,
        createdAt: jobs.createdAt,
        startedAt: jobs.startedAt,
        endedAt: jobs.endedAt,
        error: jobs.error,
        chapterCountBefore: jobs.chapterCountBefore,
        chapterCountAfter: jobs.chapterCountAfter,
        availableChapters: jobs.availableChapters,
        firstAddedTitle: jobs.firstAddedTitle,
      })
      .from(jobs)
      .where(and(eq(jobs.userId, userId), eq(jobs.bookId, bookId)))
      .orderBy(desc(jobs.id))
      .limit(pageSize)
      .offset((page - 1) * pageSize);
  }

  async update(userId: number, bookId: number) {
    const [row] = await this.db
      .select({ bookId: follows.bookId, fileId: follows.fileId, target: latestUpdate })
      .from(follows)
      .innerJoin(bookFiles, and(eq(bookFiles.id, follows.fileId), eq(bookFiles.bookId, follows.bookId)))
      .where(and(eq(follows.userId, userId), eq(follows.bookId, bookId), eq(bookFiles.format, 'epub')))
      .limit(1);
    return row?.target ? { bookId: row.bookId, fileId: row.fileId, ...row.target } : null;
  }

  async batch(user: RequestUser, dto: FollowBatchDto): Promise<MyFollowBatchResult[]> {
    const librariesAllowed = await this.scope.editableIds(user);
    const ids = [...dto.bookIds].sort((a, b) => a - b);
    return this.db.transaction(async (tx) => {
      // Same lock order as single-book enqueue. Batch size is validated before acquiring locks.
      await tx.execute(sql`select pg_advisory_xact_lock(814257,${user.id})`);
      await tx.execute(
        sql`select pg_advisory_xact_lock(814255,id) from unnest(array[${sql.join(
          ids.map((id) => sql`${id}`),
          sql`,`,
        )}]::integer[]) as locked(id) order by id`,
      );
      const rows = await tx
        .select({
          id: follows.id,
          bookId: books.id,
          libraryId: books.libraryId,
          readOnly: libraries.readOnly,
          autoEnabled: follows.autoEnabled,
          sourceStatus: follows.sourceStatus,
          statusOverride: follows.statusOverride,
          reviewReason: follows.reviewReason,
          busy: sql<boolean>`exists(select 1 from ${jobs} where ${jobs.bookId}=${books.id} and ${jobs.status} in ('queued','running'))`,
          validSource: sql<boolean>`exists(select 1 from ${bookImportIdentities} where ${bookImportIdentities.bookId}=${books.id}
        and ${bookImportIdentities.provider}='fanqie' and ${bookImportIdentities.providerBookId}=${follows.sourceBookId})`,
        })
        .from(follows)
        .innerJoin(books, eq(books.id, follows.bookId))
        .innerJoin(libraries, eq(libraries.id, books.libraryId))
        .innerJoin(bookFiles, and(eq(bookFiles.id, follows.fileId), eq(bookFiles.bookId, books.id), eq(bookFiles.format, 'epub')))
        .where(and(this.visible(user, librariesAllowed), inArray(books.id, ids), eq(follows.provider, 'fanqie')))
        .for('update', { of: follows });
      const eligible = new Map(rows.map((r) => [r.bookId, r]));
      let remaining = 20;
      if (dto.action === 'check') {
        const [queue] = await tx
          .select({ n: count() })
          .from(jobs)
          .where(and(eq(jobs.userId, user.id), inArray(jobs.status, ['running', 'queued'])));
        remaining -= queue.n;
      }
      const accepted: typeof rows = [];
      const results = dto.bookIds.map((bookId) => {
        const row = eligible.get(bookId);
        let outcome: MyFollowOutcome = 'accepted';
        if (!row || (!row.validSource && dto.action !== 'pause')) outcome = 'unavailable';
        else if (row.busy) outcome = 'busy';
        else if (dto.action === 'enable' && row.reviewReason) outcome = 'review';
        else if (dto.action === 'enable' && (row.statusOverride ?? row.sourceStatus) !== 'ongoing') outcome = 'not-ongoing';
        else if (dto.action === 'enable' && libraryFilePolicy.isReadOnly(row.libraryId, row.readOnly)) outcome = 'read-only';
        else if (dto.action === 'check' && remaining-- <= 0) outcome = 'capacity';
        else accepted.push(row);
        return { bookId, outcome };
      });
      if (!accepted.length) return results;
      if (dto.action === 'check') {
        const queued = await tx
          .insert(jobs)
          .values(accepted.map((row) => ({ bookId: row.bookId, userId: user.id, followId: row.id, operation: 'check' })))
          .returning({ bookId: jobs.bookId, id: jobs.id });
        const jobIds = new Map(queued.map((job) => [job.bookId, job.id]));
        return results.map((row) => (row.outcome === 'accepted' ? { ...row, jobId: jobIds.get(row.bookId) } : row));
      } else {
        const changes =
          dto.action === 'interval'
            ? {
                intervalHours: dto.intervalHours!,
                nextCheckAt: sql`case when ${follows.autoEnabled} or ${pendingActivation} then least(${follows.nextCheckAt}, now() + ${dto.intervalHours!}::int * interval '1 hour') else null end`,
              }
            : {
                autoEnabled: dto.action === 'enable',
                activateAfterCheck: false,
                nextCheckAt: dto.action === 'enable' ? sql`coalesce(${follows.nextCheckAt},now())` : null,
              };
        await tx
          .update(follows)
          .set({ ...changes, updatedAt: sql`clock_timestamp()` })
          .where(
            and(
              eq(follows.userId, user.id),
              inArray(
                follows.id,
                accepted.map((row) => row.id),
              ),
            ),
          );
      }
      return results;
    });
  }
}
