import { Inject, Injectable } from '@nestjs/common';
import { and, count, desc, eq, isNotNull, isNull, sql, type SQL } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import type { RequestUser } from '../../common/types/request-user';
import { DB } from '../../db';
import type * as schema from '../../db/schema';
import { absListening } from '../../db/schema/abs-listening';
import { bookmarks, books, readingSessions } from '../../db/schema';
import { AbsCatalogRepository } from './abs-catalog.repository';

@Injectable()
export class AbsListeningRepository {
  constructor(
    @Inject(DB) private readonly db: NodePgDatabase<typeof schema>,
    private readonly catalog: AbsCatalogRepository,
  ) {}

  async preference(userId: number, bookId: number) {
    const [row] = await this.db
      .select()
      .from(absListening)
      .where(and(eq(absListening.userId, userId), eq(absListening.bookId, bookId)))
      .limit(1);
    return row;
  }

  async remember(userId: number, bookId: number, startedAt: Date, hidden?: boolean) {
    const insert = this.db.insert(absListening).values({ userId, bookId, startedAt, hidden });
    if (hidden === undefined) await insert.onConflictDoNothing();
    else await insert.onConflictDoUpdate({ target: [absListening.userId, absListening.bookId], set: { hidden } });
  }

  async bookmarks(user: RequestUser, bookId?: number, time?: number) {
    const scope = await this.catalog.scope(user);
    return this.db
      .select({
        id: bookmarks.clientId,
        bookId: bookmarks.bookId,
        title: bookmarks.title,
        position: bookmarks.positionSeconds,
        createdAt: bookmarks.createdAt,
      })
      .from(bookmarks)
      .innerJoin(books, eq(bookmarks.bookId, books.id))
      .where(
        and(
          scope.visible,
          eq(bookmarks.userId, user.id),
          isNull(bookmarks.deletedAt),
          isNull(bookmarks.cfi),
          isNotNull(bookmarks.positionSeconds),
          bookId === undefined ? undefined : eq(bookmarks.bookId, bookId),
          time === undefined ? undefined : eq(bookmarks.positionSeconds, Math.fround(time)),
        ),
      )
      .orderBy(desc(bookmarks.createdAt), desc(bookmarks.id))
      .limit(time === undefined ? 100 : 1);
  }

  private sessionPage(visible: SQL | undefined, limit: number, offset: number) {
    const sessions = readingSessions;
    return this.db
      .select({
        id: sessions.sessionId,
        bookId: sessions.bookId,
        timeListening: sessions.durationSeconds,
        endProgress: sessions.endProgress,
        progressDelta: sessions.progressDelta,
        startedAt: sessions.startedAt,
        endedAt: sessions.endedAt,
      })
      .from(sessions)
      .innerJoin(books, eq(sessions.bookId, books.id))
      .where(visible)
      .orderBy(desc(sessions.startedAt), desc(sessions.id))
      .limit(limit)
      .offset(offset);
  }

  async sessions(user: RequestUser, limit: number, page: number) {
    const scope = await this.catalog.scope(user);
    const visible = and(scope.visible, eq(readingSessions.userId, user.id), eq(readingSessions.sessionType, 'listen'));
    const [rows, [{ total }]] = await Promise.all([
      this.sessionPage(visible, limit, page * limit),
      this.db.select({ total: count() }).from(readingSessions).innerJoin(books, eq(readingSessions.bookId, books.id)).where(visible),
    ]);
    return { rows, total };
  }

  async stats(user: RequestUser, timeZone: string) {
    const sessions = readingSessions;
    const scope = await this.catalog.scope(user);
    const visible = and(scope.visible, eq(sessions.userId, user.id), eq(sessions.sessionType, 'listen'));
    const join = eq(sessions.bookId, books.id);
    const day = sql<string>`to_char(${sessions.startedAt} at time zone ${timeZone},'YYYY-MM-DD')`.as('day');
    const weekday = sql<string>`to_char(${sessions.startedAt} at time zone ${timeZone},'FMDay')`.as('weekday');
    const total = sql<number>`coalesce(sum(${sessions.durationSeconds}),0)`.mapWith(Number);
    const [totals, days, weekdays, recent] = await Promise.all([
      this.db
        .select({ bookId: sessions.bookId, total })
        .from(sessions)
        .innerJoin(books, join)
        .where(visible)
        .groupBy(sessions.bookId)
        .orderBy(desc(total), desc(sessions.bookId))
        .limit(80),
      this.db
        .select({ day, total })
        .from(sessions)
        .innerJoin(books, join)
        .where(visible)
        .groupBy(sql`1`)
        .orderBy(sql`1 desc`)
        .limit(366),
      this.db
        .select({ weekday, total })
        .from(sessions)
        .innerJoin(books, join)
        .where(visible)
        .groupBy(sql`1`)
        .limit(7),
      this.sessionPage(visible, 10, 0),
    ]);
    return { totals, days, weekdays, recent };
  }
}
