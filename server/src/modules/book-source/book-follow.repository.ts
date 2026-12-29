import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { followReviewDetail } from '@bookorbit/types';
import { and, eq, exists, getTableColumns, inArray, ne, notExists, or, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { RequestUser } from '../../common/types/request-user';
import { buildContentFilterClauses } from '../../common/utils/content-filter-sql.utils';
import { laterFollowSuccess } from '../../common/utils/book-follow-recovery.utils';
import { DB } from '../../db/db.module';
import * as schema from '../../db/schema';
import {
  bookFollows as follows,
  bookFollowJobs as jobs,
  bookFiles,
  bookImportIdentities,
  users,
  books,
  bookMetadata,
  bookSerialization,
} from '../../db/schema';
import { afterPosition, keysetOrder, microseconds, type KeysetColumns } from '../jobs/job-keyset';
import type { SourceCountQuery, SourceListQuery } from '../jobs/job-source';

const nextInterval = sql`now() + ${follows.intervalHours} * interval '1 hour'`;
const subscription = sql`${follows.id} = ${jobs.followId} and ${follows.userId} = ${jobs.userId} and ${follows.bookId} = ${jobs.bookId}`;
const mappedCount = sql`(select jsonb_array_length(${follows.chapters}) from ${follows} where ${subscription})`;
const subscriptionStatus = sql`(select ${follows.sourceStatus} from ${follows} where ${subscription})`;
const earlyRetry = sql`now() + interval '15 minutes'`;
// Older imports may have been cancelled without clearing the pending flag.
export const pendingActivation = sql<boolean>`(${follows.activateAfterCheck} and not ${follows.autoEnabled}
  and ${follows.statusOverride} is null and ${follows.reviewReason} is null
  and (${follows.nextCheckAt} is not null
    or (select 1 from ${jobs} where ${subscription} and ${jobs.cancelRequested} limit 1) is null))`;
const followFields = { ...getTableColumns(follows), activateAfterCheck: pendingActivation };
const pendingDue = sql`(${pendingActivation} and (${follows.nextCheckAt} <= now()
  or (${follows.nextCheckAt} is null and greatest(${follows.updatedAt},
    (select ${jobs.updatedAt} from ${jobs} where ${subscription} order by ${jobs.id} desc limit 1))
      + ${follows.intervalHours} * interval '1 hour' <= now())))`;
const automaticDue = and(eq(follows.autoEnabled, true), sql`${follows.nextCheckAt} <= now()`);

@Injectable()
export class BookFollowRepository {
  constructor(@Inject(DB) private readonly db: NodePgDatabase<typeof schema>) {}

  async get(userId: number, bookId: number) {
    const [row] = await this.db
      .select(followFields)
      .from(follows)
      .where(and(eq(follows.userId, userId), eq(follows.bookId, bookId)))
      .limit(1);
    return row ?? null;
  }

  async target(id: number, userId: number) {
    const [row] = await this.db
      .select(followFields)
      .from(follows)
      .where(and(eq(follows.id, id), eq(follows.userId, userId)))
      .limit(1);
    if (!row) throw new NotFoundException();
    return row;
  }

  async candidates(bookId: number) {
    return this.db
      .select({ sourceBookId: bookImportIdentities.providerBookId })
      .from(bookImportIdentities)
      .where(and(eq(bookImportIdentities.bookId, bookId), eq(bookImportIdentities.provider, 'fanqie')))
      .limit(10);
  }

  async sourceIdentitiesByTitle(libraryId: number, title: string, user: RequestUser) {
    return this.db
      .selectDistinct({ sourceBookId: bookImportIdentities.providerBookId })
      .from(bookImportIdentities)
      .innerJoin(books, eq(books.id, bookImportIdentities.bookId))
      .innerJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .leftJoin(
        bookSerialization,
        and(
          eq(bookSerialization.bookId, books.id),
          eq(bookSerialization.provider, bookImportIdentities.provider),
          eq(bookSerialization.sourceBookId, bookImportIdentities.providerBookId),
        ),
      )
      .where(
        and(
          eq(books.libraryId, libraryId),
          eq(books.status, 'present'),
          ...(!user.isSuperuser ? buildContentFilterClauses(user.contentFilters, this.db) : []),
          or(eq(bookMetadata.title, title), sql`${bookSerialization.aliases} ? ${title}`),
          eq(bookImportIdentities.provider, 'fanqie'),
        ),
      )
      .orderBy(bookImportIdentities.providerBookId)
      .limit(3);
  }

  async files(bookId: number) {
    return this.db
      .select({ id: bookFiles.id, name: bookFiles.relPath })
      .from(bookFiles)
      .where(and(eq(bookFiles.bookId, bookId), eq(bookFiles.format, 'epub')))
      .orderBy(bookFiles.id)
      .limit(20);
  }

  async save(
    userId: number,
    bookId: number,
    input: Pick<typeof follows.$inferInsert, 'fileId' | 'sourceBookId' | 'autoEnabled' | 'statusOverride' | 'activateAfterCheck'>,
    resetBaseline = false,
  ) {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(814255, ${bookId})`);
      const [active] = await tx
        .select({ id: jobs.id })
        .from(jobs)
        .where(and(eq(jobs.bookId, bookId), inArray(jobs.status, ['queued', 'running'])))
        .limit(1);
      if (active) throw new ConflictException('追更任务正在执行，请先等待或取消');
      const [existing] = await tx
        .select(followFields)
        .from(follows)
        .where(and(eq(follows.bookId, bookId), eq(follows.userId, userId)))
        .limit(1);
      if (existing && input.activateAfterCheck !== undefined) throw new ConflictException('此书已配置追更');
      if (existing?.fileId === input.fileId && existing.chapters.length && existing.sourceBookId !== input.sourceBookId)
        throw new ConflictException('文件已有不同的原始来源，需要核对后关联');
      const review = followReviewDetail(existing?.reviewReason);
      const uncertain = review?.reason === 'commit-uncertain' && existing?.fileId === input.fileId;
      if (uncertain && input.autoEnabled) throw new ConflictException('请先核对原书与备份，再开启自动追更');
      const keepMapping = !!existing?.chapters.length && review?.reason !== 'file-changed' && review?.reason !== 'missing-baseline';
      const differentTarget = existing && (existing.fileId !== input.fileId || existing.sourceBookId !== input.sourceBookId);
      const changed = (resetBaseline && !keepMapping) || differentTarget;
      const preserve = !changed && !resetBaseline && !input.statusOverride && input.autoEnabled === undefined;
      const autoEnabled = input.autoEnabled ?? (preserve && !uncertain && !!existing?.autoEnabled);
      const activateAfterCheck = input.activateAfterCheck ?? (preserve && !!existing?.activateAfterCheck);
      const automaticDeadline = !changed && existing?.autoEnabled && existing.nextCheckAt ? existing.nextCheckAt : sql`now()`;
      const nextCheckAt = autoEnabled ? automaticDeadline : activateAfterCheck ? (existing?.nextCheckAt ?? earlyRetry) : null;
      const values = {
        ...input,
        autoEnabled,
        activateAfterCheck,
        updatedAt: sql`clock_timestamp()`,
        nextCheckAt,
        ...(changed
          ? {
              chapters: [],
              baselineSha256: null,
              availableChapters: 0,
              reviewReason: uncertain ? existing.reviewReason : !differentTarget && existing?.reviewReason ? 'missing-baseline' : null,
              sourceStatus: 'unknown' as const,
              statusEvidence: null,
              checkedAt: null,
            }
          : {}),
      };
      const [row] = existing
        ? await tx.update(follows).set(values).where(eq(follows.id, existing.id)).returning()
        : await tx
            .insert(follows)
            .values({ ...values, userId, bookId, provider: 'fanqie' })
            .returning();
      return row!;
    });
  }

  async patch(id: number, userId: number, values: Partial<typeof follows.$inferInsert>, job?: Pick<typeof jobs.$inferSelect, 'id' | 'workerId'>) {
    const owned = job
      ? sql`exists (select 1 from ${jobs} where ${jobs.id} = ${job.id} and ${jobs.workerId} = ${job.workerId}
      and ${jobs.followId} = ${id} and ${jobs.userId} = ${userId} and ${jobs.status} = 'running' and not ${jobs.cancelRequested}
      and ${jobs.leaseUntil} > now() for update)`
      : undefined;
    const [updated] = await this.db
      .update(follows)
      .set({ ...values, updatedAt: new Date() })
      .where(and(eq(follows.id, id), eq(follows.userId, userId), owned))
      .returning({ id: follows.id });
    if (job && !updated) throw new DOMException('追更任务已取消或已失去执行权', 'AbortError');
  }

  private stillDue(id: number, userId: number, version: string, pending: boolean) {
    return and(eq(follows.id, id), eq(follows.userId, userId), pending ? pendingDue : automaticDue, sql`${follows.updatedAt}::text = ${version}`);
  }

  async rescheduleDue(follow: Awaited<ReturnType<BookFollowRepository['due']>>[number], action: 'disable' | 'busy' | 'defer') {
    const nextCheckAt = action === 'busy' ? sql`now() + interval '5 minutes'` : nextInterval;
    await this.db
      .update(follows)
      .set({
        updatedAt: sql`clock_timestamp()`,
        ...(action === 'disable' ? { autoEnabled: false, activateAfterCheck: false, nextCheckAt: null } : { nextCheckAt }),
      })
      .where(this.stillDue(follow.id, follow.userId, follow.scheduleVersion, follow.activateAfterCheck));
  }

  async enqueue(
    follow: Pick<typeof follows.$inferSelect, 'id' | 'bookId' | 'userId'> & { scheduleVersion?: string; activateAfterCheck?: boolean },
    operation: 'check' | 'update' | 'automatic',
  ) {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(814257, ${follow.userId})`);
      await tx.execute(sql`select pg_advisory_xact_lock(814255, ${follow.bookId})`);
      const [active] = await tx
        .select()
        .from(jobs)
        .where(and(eq(jobs.bookId, follow.bookId), inArray(jobs.status, ['queued', 'running'])))
        .limit(1);
      if (active) {
        if (active.userId !== follow.userId) throw new ConflictException('此书已有追更任务');
        if (active.operation !== operation) throw new ConflictException('此书已有其他追更操作，请等待当前任务完成');
        return active;
      }
      if (operation === 'automatic' || (operation === 'check' && follow.activateAfterCheck && follow.scheduleVersion !== undefined)) {
        if (!follow.scheduleVersion) throw new ConflictException('追更排期已变化');
        const [reserved] = await tx
          .update(follows)
          .set({ nextCheckAt: nextInterval, updatedAt: sql`clock_timestamp()` })
          .where(and(this.stillDue(follow.id, follow.userId, follow.scheduleVersion, operation === 'check'), eq(follows.bookId, follow.bookId)))
          .returning({ id: follows.id });
        if (!reserved) throw new ConflictException('追更排期已变化');
      }
      const [count] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(jobs)
        .where(and(eq(jobs.userId, follow.userId), inArray(jobs.status, ['queued', 'running'])));
      if ((count?.n ?? 0) >= 20) throw new ConflictException('活动追更任务已达20个');
      const [row] = await tx.insert(jobs).values({ followId: follow.id, userId: follow.userId, bookId: follow.bookId, operation }).returning();
      return row!;
    });
  }

  async latest(userId: number, bookId: number) {
    const [row] = await this.db
      .select()
      .from(jobs)
      .where(and(eq(jobs.userId, userId), eq(jobs.bookId, bookId)))
      .orderBy(sql`${jobs.id} desc`)
      .limit(1);
    return row ?? null;
  }

  async due() {
    return this.db
      .select({
        id: follows.id,
        bookId: follows.bookId,
        fileId: follows.fileId,
        userId: follows.userId,
        sourceStatus: follows.sourceStatus,
        statusOverride: follows.statusOverride,
        autoEnabled: follows.autoEnabled,
        activateAfterCheck: sql<boolean>`${follows.activateAfterCheck} and not ${follows.autoEnabled}`,
        availableChapters: follows.availableChapters,
        scheduleVersion: sql<string>`${follows.updatedAt}::text`,
      })
      .from(follows)
      .where(
        and(
          or(automaticDue, pendingDue),
          notExists(
            this.db
              .select({ id: jobs.id })
              .from(jobs)
              .where(and(eq(jobs.bookId, follows.bookId), inArray(jobs.status, ['queued', 'running']))),
          ),
        ),
      )
      .orderBy(sql`coalesce(${follows.nextCheckAt}, ${follows.updatedAt})`, follows.id)
      .limit(10);
  }

  private async retryFailure(
    tx: NodePgDatabase<typeof schema>,
    job: Pick<typeof jobs.$inferSelect, 'id' | 'userId' | 'followId' | 'fileId' | 'operation'>,
  ) {
    if (!job.fileId || (job.operation !== 'automatic' && job.operation !== 'check')) return;
    const pending = job.operation === 'check';
    const repeated = sql`(select ${jobs.status} from ${jobs}
      where ${jobs.followId} = ${job.followId} and ${jobs.userId} = ${job.userId}
        and ${jobs.fileId} = ${job.fileId} and ${jobs.operation} = ${job.operation} and ${jobs.id} < ${job.id}
      order by ${jobs.id} desc limit 1) = 'failed'`;
    const nextCheckAt = pending
      ? sql`case when ${repeated} then ${nextInterval} else ${earlyRetry} end`
      : sql`case when ${repeated} then ${follows.nextCheckAt} else least(${follows.nextCheckAt}, ${earlyRetry}) end`;
    await tx
      .update(follows)
      .set({ nextCheckAt, updatedAt: sql`clock_timestamp()` })
      .where(
        and(
          eq(follows.id, job.followId),
          eq(follows.userId, job.userId),
          eq(follows.fileId, job.fileId),
          pending ? pendingActivation : eq(follows.autoEnabled, true),
        ),
      );
  }

  async claim(workerId: string) {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(814256, 1)`);
      const interrupted = '上次任务中断，请检查文件后重新发起';
      const expired = await tx
        .update(jobs)
        .set({
          status: sql`case when ${jobs.phase} = 'committing' then 'needs-you' when ${jobs.cancelRequested} then 'cancelled' else 'failed' end`,
          result: sql`case when ${jobs.phase} = 'committing' then 'needs-you' when ${jobs.cancelRequested} then 'cancelled' else 'failed' end`,
          endedAt: sql`clock_timestamp()`,
          chapterCountAfter: mappedCount,
          sourceStatus: subscriptionStatus,
          error: sql`case when ${jobs.phase} = 'committing' then ${interrupted} when ${jobs.cancelRequested} then null else '追更任务在写入原书前中断，未修改原书' end`,
          updatedAt: new Date(),
          workerId: null,
          leaseUntil: null,
        })
        .where(and(eq(jobs.status, 'running'), sql`${jobs.leaseUntil} < now()`))
        .returning({
          id: jobs.id,
          followId: jobs.followId,
          userId: jobs.userId,
          fileId: jobs.fileId,
          status: jobs.status,
          operation: jobs.operation,
        });
      const uncertain = expired.filter((row) => row.status === 'needs-you');
      if (uncertain.length) {
        await tx
          .update(follows)
          .set({ reviewReason: interrupted, autoEnabled: false, activateAfterCheck: false, nextCheckAt: null, updatedAt: new Date() })
          .where(or(...uncertain.map((row) => and(eq(follows.id, row.followId), eq(follows.userId, row.userId)))));
      }
      // The global claim lock permits only one running follow job at a time.
      for (const job of expired) if (job.status === 'failed') await this.retryFailure(tx, job);
      const [running] = await tx.select({ id: jobs.id }).from(jobs).where(eq(jobs.status, 'running')).limit(1);
      if (running) return null;
      const [queued] = await tx.select().from(jobs).where(eq(jobs.status, 'queued')).orderBy(jobs.id).for('update', { skipLocked: true }).limit(1);
      if (!queued) return null;
      const [row] = await tx
        .update(jobs)
        .set({
          status: 'running',
          workerId,
          updatedAt: new Date(),
          leaseUntil: sql`now() + interval '60 seconds'`,
          startedAt: sql`coalesce(${jobs.startedAt},clock_timestamp())`,
          chapterCountBefore: sql`coalesce(${jobs.chapterCountBefore},${mappedCount})`,
          previousStatus: sql`coalesce(${jobs.previousStatus},${subscriptionStatus})`,
          fileId: sql`(select ${follows.fileId} from ${follows} where ${subscription})`,
        })
        .where(eq(jobs.id, queued.id))
        .returning();
      return row!;
    });
  }

  async heartbeat(id: number, workerId: string) {
    const [row] = await this.db
      .update(jobs)
      .set({ leaseUntil: sql`now() + interval '60 seconds'` })
      .where(and(eq(jobs.id, id), eq(jobs.workerId, workerId), eq(jobs.status, 'running'), sql`${jobs.leaseUntil} > now()`))
      .returning();
    return row;
  }

  async progress(id: number, workerId: string, values: Pick<Partial<typeof jobs.$inferInsert>, 'phase' | 'done' | 'total'>) {
    await this.db
      .update(jobs)
      .set({ ...values, updatedAt: new Date() })
      .where(
        and(
          eq(jobs.id, id),
          eq(jobs.workerId, workerId),
          eq(jobs.status, 'running'),
          sql`${jobs.leaseUntil} > now()`,
          values.phase ? sql`${jobs.phase} <> 'committing'` : eq(jobs.phase, 'downloading'),
        ),
      );
  }

  async beginCommit(id: number, workerId: string) {
    const [row] = await this.db
      .update(jobs)
      .set({ phase: 'committing', chapterCountBefore: mappedCount, updatedAt: new Date() })
      .where(
        and(
          eq(jobs.id, id),
          eq(jobs.workerId, workerId),
          eq(jobs.status, 'running'),
          eq(jobs.cancelRequested, false),
          sql`${jobs.leaseUntil} > now()`,
        ),
      )
      .returning();
    return row;
  }

  async defer(id: number, workerId: string) {
    await this.db
      .update(jobs)
      .set({
        status: sql`case when ${jobs.cancelRequested} then 'cancelled' else 'queued' end`,
        result: sql`case when ${jobs.cancelRequested} then 'cancelled' else null end`,
        endedAt: sql`case when ${jobs.cancelRequested} then clock_timestamp() else null end`,
        phase: 'checking',
        workerId: null,
        leaseUntil: null,
        done: 0,
        total: null,
        updatedAt: new Date(),
      })
      .where(
        and(eq(jobs.id, id), eq(jobs.workerId, workerId), eq(jobs.status, 'running'), ne(jobs.phase, 'committing'), sql`${jobs.leaseUntil} > now()`),
      );
  }

  async finish(
    id: number,
    workerId: string,
    outcome: 'completed' | 'failed' | 'needs-you' | 'cancelled',
    error: string | null = null,
    checked?: Partial<
      Pick<
        typeof follows.$inferInsert,
        | 'sourceStatus'
        | 'statusEvidence'
        | 'checkedAt'
        | 'autoEnabled'
        | 'activateAfterCheck'
        | 'availableChapters'
        | 'reviewReason'
        | 'nextCheckAt'
        | 'chapters'
        | 'baselineSha256'
      >
    >,
  ) {
    return this.db.transaction(async (tx) => {
      const [finished] = await tx
        .select({
          id: jobs.id,
          userId: jobs.userId,
          followId: jobs.followId,
          fileId: jobs.fileId,
          operation: jobs.operation,
          cancelRequested: jobs.cancelRequested,
          phase: jobs.phase,
        })
        .from(jobs)
        .where(and(eq(jobs.id, id), eq(jobs.workerId, workerId), eq(jobs.status, 'running'), sql`${jobs.leaseUntil} > now()`))
        .for('update');
      if (!finished) return;
      const status = finished.phase === 'committing' && outcome !== 'completed' ? 'needs-you' : finished.cancelRequested ? 'cancelled' : outcome;
      const target = and(eq(follows.id, finished.followId), eq(follows.userId, finished.userId));
      if (status === 'completed' && checked) {
        await tx
          .update(follows)
          .set({ ...checked, updatedAt: sql`clock_timestamp()` })
          .where(and(target, checked.autoEnabled ? pendingActivation : undefined));
      }
      await tx
        .update(jobs)
        .set({
          status,
          result: status,
          error: status === 'cancelled' ? null : error,
          workerId: null,
          leaseUntil: null,
          updatedAt: new Date(),
          endedAt: sql`clock_timestamp()`,
          chapterCountAfter: mappedCount,
          sourceStatus: subscriptionStatus,
          availableChapters: sql`(select ${follows.availableChapters} from ${follows} where ${subscription})`,
          ...(status === 'completed'
            ? {
                firstAddedHref: sql`case when ${jobs.phase}='committing' then (select ${follows.chapters}->${jobs.chapterCountBefore}->>'href' from ${follows} where ${subscription}) end`,
                firstAddedTitle: sql`case when ${jobs.phase}='committing' then (select ${follows.chapters}->${jobs.chapterCountBefore}->>'title' from ${follows} where ${subscription}) end`,
              }
            : {}),
        })
        .where(eq(jobs.id, id));
      if (status === 'failed') await this.retryFailure(tx, finished);
      if (status === 'needs-you') {
        await tx
          .update(follows)
          .set({
            reviewReason: error?.slice(0, 100) ?? null,
            autoEnabled: false,
            activateAfterCheck: false,
            nextCheckAt: null,
            updatedAt: new Date(),
          })
          .where(target);
      }
      if (status === 'completed' || status === 'needs-you') {
        await tx
          .update(jobs)
          .set({ status: 'cancelled', updatedAt: new Date() })
          .where(and(eq(jobs.userId, finished.userId), eq(jobs.followId, finished.followId), eq(jobs.status, 'needs-you'), sql`${jobs.id} < ${id}`));
      }
      return status;
    });
  }

  async cancel(id: number, userId: number) {
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .update(jobs)
        .set({
          cancelRequested: true,
          updatedAt: new Date(),
          status: sql`case when ${jobs.status} = 'queued' then 'cancelled' else ${jobs.status} end`,
          result: sql`case when ${jobs.status}='queued' then 'cancelled' else ${jobs.result} end`,
          endedAt: sql`case when ${jobs.status}='queued' then clock_timestamp() else ${jobs.endedAt} end`,
        })
        .where(and(eq(jobs.id, id), eq(jobs.userId, userId), inArray(jobs.status, ['queued', 'running']), sql`${jobs.phase} <> 'committing'`))
        .returning();
      if (row) {
        await tx
          .update(follows)
          .set({ activateAfterCheck: false, nextCheckAt: null, updatedAt: sql`clock_timestamp()` })
          .where(and(eq(follows.id, row.followId), eq(follows.userId, userId), eq(follows.activateAfterCheck, true), eq(follows.autoEnabled, false)));
      }
      return row;
    });
  }

  private unresolvedFailure(cutoffAt: Date) {
    return sql`(${jobs.status} = 'failed' and ${jobs.updatedAt} > ${cutoffAt} and ${notExists(laterFollowSuccess(this.db))})`;
  }

  private viewWhere(query: SourceCountQuery, view: SourceListQuery['view']) {
    const condition =
      view === 'queue'
        ? inArray(jobs.status, ['queued', 'running'])
        : view === 'needs-you'
          ? eq(jobs.status, 'needs-you')
          : view === 'failed'
            ? this.unresolvedFailure(query.cutoffAt)
            : sql`(${jobs.status} in ('completed','cancelled') or (${jobs.status} = 'failed' and not ${this.unresolvedFailure(query.cutoffAt)}))`;
    return and(query.owner ? eq(jobs.userId, query.owner.id) : undefined, condition);
  }

  async pageForJobs(query: SourceListQuery) {
    const rank = sql`case when ${jobs.status} = 'running' then 0 else 1 end`;
    const columns: KeysetColumns = {
      prefix:
        query.view === 'queue'
          ? [
              { kind: 'number', expr: rank },
              { kind: 'number', expr: sql`0::integer` },
            ]
          : [{ kind: 'time', expr: sql`${jobs.updatedAt}` }],
      suffix: query.view === 'queue' ? [{ kind: 'time', expr: sql`${jobs.createdAt}` }] : [],
      id: { kind: 'number', expr: sql`${jobs.id}` },
    };
    const rows = await this.db
      .select({
        job: jobs,
        name: users.username,
        followRecovered:
          query.view === 'history'
            ? sql<boolean>`case when ${jobs.status} = 'failed' then ${exists(laterFollowSuccess(this.db))} else false end`
            : sql<boolean>`false`,
        nextFollowCheckAt:
          query.view === 'failed'
            ? sql`(select ${follows.nextCheckAt} from ${follows} where ${subscription}
              and ${follows.fileId} = ${jobs.fileId} and (${follows.autoEnabled} or ${pendingActivation}) and ${follows.nextCheckAt} > now())`.mapWith(
                follows.nextCheckAt,
              )
            : sql<null>`null`,
        createdMicros: microseconds(sql`${jobs.createdAt}`),
        updatedMicros: microseconds(sql`${jobs.updatedAt}`),
      })
      .from(jobs)
      .innerJoin(users, eq(users.id, jobs.userId))
      .where(and(this.viewWhere(query, query.view), query.after ? afterPosition(columns, query.view, query.after, query.typeIndex) : undefined))
      .orderBy(...keysetOrder(columns, query.view))
      .limit(query.limit);
    return rows.map((row) => ({
      ...row,
      key: {
        prefix: query.view === 'queue' ? [row.job.status === 'running' ? 0 : 1, 0] : [row.updatedMicros],
        suffix: query.view === 'queue' ? [row.createdMicros] : [],
        id: row.job.id,
      },
    }));
  }

  async countForJobs(query: SourceCountQuery) {
    const [row] = await this.db
      .select({
        queue: sql<number>`count(*) filter (where ${jobs.status} in ('queued','running'))::int`,
        needsYou: sql<number>`count(*) filter (where ${jobs.status} = 'needs-you')::int`,
        failed: sql<number>`count(*) filter (where ${jobs.status} = 'failed')::int`,
        running: sql<number>`count(*) filter (where ${jobs.status} = 'running')::int`,
        queued: sql<number>`count(*) filter (where ${jobs.status} = 'queued')::int`,
      })
      .from(jobs)
      .where(
        and(
          query.owner ? eq(jobs.userId, query.owner.id) : undefined,
          or(inArray(jobs.status, ['queued', 'running', 'needs-you']), this.unresolvedFailure(query.cutoffAt)),
        ),
      );
    return {
      queue: row?.queue ?? 0,
      needsYou: row?.needsYou ?? 0,
      failed: row?.failed ?? 0,
      running: row?.running ?? 0,
      queued: row?.queued ?? 0,
      paused: 0,
    };
  }
}
