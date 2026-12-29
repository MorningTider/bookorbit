import { Inject, Injectable } from '@nestjs/common';
import type { ReadingAlertOptions, ReadingSubscription } from '@bookorbit/types';
import { and, eq, or, count, desc, exists, inArray, lte, gt, notExists, sql, type SQL } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { DB } from '../../db';
import * as schema from '../../db/schema';
import {
  readingAlertPreferences as prefs,
  readingSubscriptions as subscriptions,
  readingAlertDeliveries as deliveries,
  books,
  authors,
  bookAuthors,
  bookSeries,
  bookSeriesMemberships as seriesLinks,
  bookFollowJobs as jobs,
  bookMetadata,
} from '../../db/schema';
import { LibraryScopeService } from '../../common/library-scope/library-scope.service';
import type { RequestUser } from '../../common/types/request-user';
import { laterFollowSuccess } from '../../common/utils/book-follow-recovery.utils';
import { buildContentFilterClauses } from '../../common/utils/content-filter-sql.utils';
import type { ReadingTargetDto } from './dto/reading-subscriptions.dto';

const targetPredicate = (target: ReadingTargetDto) =>
  target.kind === 'author' ? eq(subscriptions.authorId, target.targetId) : eq(subscriptions.seriesId, target.targetId);
const pageSize = 20;
export const initialOptions: ReadingAlertOptions = {
  updates: false,
  failures: false,
  completions: false,
  newBooks: true,
  digest: false,
  inApp: true,
  desktop: false,
  digestEmail: false,
};
const jobUpdate = sql`${jobs.result}='completed' and ${jobs.firstAddedHref} is not null`;
const jobCompletion = sql`${jobs.result}='completed' and ${jobs.previousStatus}='ongoing' and ${jobs.sourceStatus}='completed'`;
const jobFailure = sql`${jobs.result} in ('failed','needs-you')`;
const jobKey = sql<string>`case when ${jobFailure} then concat('failure:',${jobs.bookId},':',${jobs.result},':',to_char(${jobs.endedAt} at time zone 'UTC','YYYYMMDD')) else concat('job:',${jobs.id}) end`;
const bookKey = sql<string>`concat('book:',${books.id})`;
type ScanClaim = Pick<typeof prefs.$inferSelect, 'userId' | 'nextScanAt'>;

function ownsClaim(claim: ScanClaim) {
  return and(
    eq(prefs.userId, claim.userId),
    sql`${prefs.nextScanAt} > now() and date_trunc('milliseconds', ${prefs.nextScanAt}) = ${claim.nextScanAt.toISOString()}::timestamptz`,
  );
}

@Injectable()
export class ReadingSubscriptionsRepository {
  constructor(
    @Inject(DB) private readonly db: NodePgDatabase<typeof schema>,
    private readonly scope: LibraryScopeService,
  ) {}
  async visible(user: RequestUser) {
    const ids = await this.scope.visibleIdsOrAll(user);
    return and(
      eq(books.status, 'present'),
      ids === null ? undefined : inArray(books.libraryId, ids),
      ...(!user.isSuperuser ? buildContentFilterClauses(user.contentFilters, this.db) : []),
    )!;
  }
  private targetVisible(visible: SQL, target?: ReadingTargetDto) {
    const byAuthor = exists(
      this.db
        .select({ id: books.id })
        .from(bookAuthors)
        .innerJoin(books, eq(books.id, bookAuthors.bookId))
        .where(and(visible, eq(bookAuthors.authorId, target?.targetId ?? subscriptions.authorId))),
    );
    const bySeries = exists(
      this.db
        .select({ id: books.id })
        .from(seriesLinks)
        .innerJoin(books, eq(books.id, seriesLinks.bookId))
        .where(and(visible, eq(seriesLinks.seriesId, target?.targetId ?? subscriptions.seriesId))),
    );
    return target ? (target.kind === 'author' ? byAuthor : bySeries) : or(byAuthor, bySeries);
  }
  async canSubscribe(user: RequestUser, target: ReadingTargetDto) {
    const predicate = this.targetVisible(await this.visible(user), target);
    const [result] = await this.db
      .select({ id: sql<number>`1` })
      .from(target.kind === 'author' ? authors : bookSeries)
      .where(and(eq(target.kind === 'author' ? authors.id : bookSeries.id, target.targetId), predicate))
      .limit(1);
    return !!result;
  }
  async list(user: RequestUser, page: number) {
    const where = and(eq(subscriptions.userId, user.id), this.targetVisible(await this.visible(user)));
    const [counts, rows] = await Promise.all([
      this.db.select({ total: count() }).from(subscriptions).where(where),
      this.db
        .select({ author: subscriptions.authorId, series: subscriptions.seriesId, name: sql<string>`coalesce(${authors.name}, ${bookSeries.name})` })
        .from(subscriptions)
        .leftJoin(authors, eq(authors.id, subscriptions.authorId))
        .leftJoin(bookSeries, eq(bookSeries.id, subscriptions.seriesId))
        .where(where)
        .orderBy(desc(subscriptions.id))
        .limit(pageSize)
        .offset((page - 1) * pageSize),
    ]);
    const items: ReadingSubscription[] = rows.map((row) => ({
      kind: row.author ? 'author' : 'series',
      targetId: row.author ?? row.series!,
      name: row.name,
    }));
    return { items, total: counts[0].total };
  }
  async status(userId: number, target: ReadingTargetDto) {
    const rows = await this.db
      .select({ id: subscriptions.id })
      .from(subscriptions)
      .where(and(eq(subscriptions.userId, userId), targetPredicate(target)))
      .limit(1);
    return !!rows.length;
  }
  async subscribe(userId: number, target: ReadingTargetDto, enable: boolean) {
    await this.db.transaction(async (tx) => {
      if (!enable) {
        await tx
          .update(prefs)
          .set({ nextScanAt: sql`now()` })
          .where(eq(prefs.userId, userId));
        await tx.delete(subscriptions).where(and(eq(subscriptions.userId, userId), targetPredicate(target)));
        return;
      }
      await tx
        .insert(prefs)
        .values({ userId, ...initialOptions })
        .onConflictDoNothing();
      await tx
        .insert(subscriptions)
        .values({ userId, ...(target.kind === 'author' ? { authorId: target.targetId } : { seriesId: target.targetId }) })
        .onConflictDoNothing();
    });
  }
  async options(userId: number) {
    const [row] = await this.db
      .select({
        updates: prefs.updates,
        failures: prefs.failures,
        completions: prefs.completions,
        newBooks: prefs.newBooks,
        digest: prefs.digest,
        inApp: prefs.inApp,
        desktop: prefs.desktop,
        digestEmail: prefs.digestEmail,
      })
      .from(prefs)
      .where(eq(prefs.userId, userId))
      .limit(1);
    return row ?? initialOptions;
  }
  async save(userId: number, options: ReadingAlertOptions) {
    await this.db
      .insert(prefs)
      .values({ userId, ...options })
      .onConflictDoUpdate({
        target: prefs.userId,
        set: {
          ...options,
          enabledAt: sql`now()`,
          lastDigestAt: sql`case when ${prefs.digest} and ${options.digest} then ${prefs.lastDigestAt} else now() end`,
          nextScanAt: sql`now()`,
        },
      });
  }
  async claim() {
    return this.db.transaction(async (tx) => {
      const rows = await tx
        .select({ userId: prefs.userId })
        .from(prefs)
        .where(and(lte(prefs.nextScanAt, sql`now()`), or(prefs.inApp, prefs.desktop, prefs.digestEmail)))
        .orderBy(prefs.nextScanAt, prefs.userId)
        .limit(12)
        .for('update', { skipLocked: true });
      if (!rows.length) return [];
      return tx
        .update(prefs)
        .set({ nextScanAt: sql`now()+interval '2 minutes'` })
        .where(
          inArray(
            prefs.userId,
            rows.map((row) => row.userId),
          ),
        )
        .returning();
    });
  }
  private matchingBooks(userId: number, since: Date, until: Date, visible: SQL) {
    const author = exists(
      this.db
        .select({ id: subscriptions.id })
        .from(subscriptions)
        .innerJoin(bookAuthors, eq(bookAuthors.authorId, subscriptions.authorId))
        .where(and(eq(subscriptions.userId, userId), eq(bookAuthors.bookId, books.id), lte(subscriptions.createdAt, books.addedAt))),
    );
    const series = exists(
      this.db
        .select({ id: subscriptions.id })
        .from(subscriptions)
        .innerJoin(seriesLinks, eq(seriesLinks.seriesId, subscriptions.seriesId))
        .where(and(eq(subscriptions.userId, userId), eq(seriesLinks.bookId, books.id), lte(subscriptions.createdAt, books.addedAt))),
    );
    return and(visible, gt(books.addedAt, since), lte(books.addedAt, until), or(author, series));
  }
  private notDelivered(userId: number, key: SQL) {
    return notExists(
      this.db
        .select({ key: deliveries.eventKey })
        .from(deliveries)
        .where(and(eq(deliveries.userId, userId), eq(deliveries.eventKey, key))),
    );
  }
  async newBooks(userId: number, since: Date, until: Date, visible: SQL) {
    return this.db
      .select({ bookId: books.id, title: bookMetadata.title, key: bookKey })
      .from(books)
      .innerJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .where(and(this.matchingBooks(userId, since, until, visible), this.notDelivered(userId, bookKey)))
      .orderBy(books.addedAt, books.id)
      .limit(50);
  }
  private unresolved() {
    // A review archived by a later run keeps its original result for the digest.
    return or(eq(jobs.status, 'needs-you'), and(eq(jobs.status, 'failed'), notExists(laterFollowSuccess(this.db))));
  }
  async followEvents(userId: number, since: Date, until: Date, visible: SQL, options: ReadingAlertOptions) {
    const valid = or(
      options.updates ? jobUpdate : undefined,
      options.completions ? jobCompletion : undefined,
      options.failures ? and(jobFailure, this.unresolved()) : undefined,
    );
    if (!valid) return [];
    return this.db
      .select({
        bookId: books.id,
        title: bookMetadata.title,
        key: jobKey,
        updated: sql<boolean>`(${jobUpdate})`,
        completed: sql<boolean>`(${jobCompletion})`,
        failed: sql<boolean>`(${jobFailure})`,
      })
      .from(jobs)
      .innerJoin(books, eq(books.id, jobs.bookId))
      .leftJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .where(and(visible, eq(jobs.userId, userId), gt(jobs.endedAt, since), lte(jobs.endedAt, until), valid, this.notDelivered(userId, jobKey)))
      .orderBy(jobs.endedAt, jobs.id)
      .limit(50);
  }
  async digest(userId: number, since: Date, until: Date, visible: SQL) {
    const [bookRows, followRows] = await Promise.all([
      this.db
        .select({ added: count() })
        .from(books)
        .where(this.matchingBooks(userId, since, until, visible)),
      this.db
        .select({
          updates: sql<number>`count(distinct ${jobs.bookId}) filter (where ${jobUpdate})::int`,
          completions: sql<number>`count(distinct ${jobs.bookId}) filter (where ${jobCompletion})::int`,
          failures: sql<number>`count(distinct ${jobs.bookId}) filter (where ${jobFailure})::int`,
          unresolved: sql<number>`count(distinct ${jobs.bookId}) filter (where ${jobFailure} and ${this.unresolved()})::int`,
        })
        .from(jobs)
        .innerJoin(books, eq(books.id, jobs.bookId))
        .where(and(visible, eq(jobs.userId, userId), gt(jobs.endedAt, since), lte(jobs.endedAt, until))),
    ]);
    return { ...bookRows[0], ...followRows[0] };
  }
  async markDigest(claim: ScanClaim, from: Date, until: Date) {
    await this.db
      .update(prefs)
      .set({ lastDigestAt: until })
      .where(and(ownsClaim(claim), sql`date_trunc('milliseconds',${prefs.lastDigestAt})<=${from.toISOString()}::timestamptz`));
  }
  async reserve(claim: ScanClaim, keys: string[]) {
    return this.db.transaction(async (tx) => {
      // A preference change, unsubscribe, or a later worker claim invalidates queued deliveries.
      const [current] = await tx.select({ userId: prefs.userId }).from(prefs).where(ownsClaim(claim)).for('update');
      if (!current) return new Set<string>();
      const rows = await tx
        .insert(deliveries)
        .values(keys.map((eventKey) => ({ userId: claim.userId, eventKey })))
        .onConflictDoNothing()
        .returning({ key: deliveries.eventKey });
      return new Set(rows.map((row) => row.key));
    });
  }
  async release(userId: number, keys: string[]) {
    await this.db.delete(deliveries).where(and(eq(deliveries.userId, userId), inArray(deliveries.eventKey, keys)));
  }
  async prune() {
    await this.db.execute(
      sql`delete from ${deliveries} where ctid in (select ctid from ${deliveries} where ${deliveries.createdAt}<now()-interval '7 days' order by ${deliveries.createdAt} limit 1000)`,
    );
  }
}
