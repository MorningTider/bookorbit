import { ConflictException, ForbiddenException, Inject, Injectable, Logger } from '@nestjs/common';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type {
  BookSerializationBadge,
  BookSerializationReadRequest,
  FollowCatalog,
  FollowChapterSnapshot,
  SerializationStatus,
} from '@bookorbit/types';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { DB } from '../../db/db.module';
import * as schema from '../../db/schema';
import { bookSerialization as states, bookSerializationReads as reads, bookFollows } from '../../db/schema';
import { BookService } from '../book/book.service';
import type { RequestUser } from '../../common/types/request-user';

@Injectable()
export class BookSerializationService {
  private readonly logger = new Logger(BookSerializationService.name);
  private async mutate<T>(event: string, fields: string, action: () => Promise<T>): Promise<T> {
    const started = Date.now();
    this.logger.log(`[${event}] [start] ${fields} - serialization operation started`);
    try {
      const value = await action();
      this.logger.log(`[${event}] [end] ${fields} durationMs=${Date.now() - started} success=true - serialization operation ended`);
      return value;
    } catch (error) {
      this.logger.warn(
        `[${event}] [fail] ${fields} durationMs=${Date.now() - started} errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error))}" - serialization operation failed`,
      );
      throw error;
    }
  }

  constructor(
    @Inject(DB) private readonly db: NodePgDatabase<typeof schema>,
    private readonly books: BookService,
  ) {}

  async verifiedChapters(bookId: number, fileId: number, catalog: FollowCatalog, fileHash: string) {
    const [row] = await this.db
      .select({ chapters: states.verifiedChapters })
      .from(states)
      .where(
        and(
          eq(states.bookId, bookId),
          eq(states.fileId, fileId),
          eq(states.provider, catalog.provider),
          eq(states.sourceBookId, catalog.sourceBookId),
          eq(states.fileHash, fileHash),
        ),
      )
      .limit(1);
    return row?.chapters ?? null;
  }

  async observe(
    bookId: number,
    fileId: number,
    catalog: FollowCatalog,
    fileHash: string,
    chapters: FollowChapterSnapshot[],
    allowCorrection = false,
  ) {
    return this.mutate('book_source.serialization_observe', `bookId=${bookId} fileId=${fileId}`, () =>
      this.db.transaction(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(814258, ${fileId})`);
        const [old] = await tx
          .select({
            bookId: states.bookId,
            provider: states.provider,
            sourceBookId: states.sourceBookId,
            sourceTitle: states.sourceTitle,
            aliases: states.aliases,
            revision: states.revision,
            fileHash: states.fileHash,
            verified: sql<boolean>`${states.verifiedChapters} is not null`,
          })
          .from(states)
          .where(eq(states.fileId, fileId))
          .limit(1);
        const conflict = '文件已有不同的原始来源，需要核对后关联';
        if (old && (old.bookId !== bookId || old.provider !== catalog.provider)) throw new ConflictException(conflict);
        const correcting = old && old.sourceBookId !== catalog.sourceBookId;
        if (correcting) {
          if (!allowCorrection || old.revision || old.verified) throw new ConflictException(conflict);
          const [mapped] = await tx
            .select({ fileId: bookFollows.fileId })
            .from(bookFollows)
            .where(and(eq(bookFollows.fileId, fileId), sql`jsonb_array_length(${bookFollows.chapters}) > 0`))
            .limit(1);
          if (mapped) throw new ConflictException(conflict);
        }
        // Before shared snapshots, only the individual mappings carried the original IDs.
        if (old && !old.verified && !correcting) {
          const [conflicting] = await tx
            .select({ fileId: bookFollows.fileId })
            .from(bookFollows)
            .where(
              and(
                eq(bookFollows.fileId, fileId),
                eq(bookFollows.sourceBookId, catalog.sourceBookId),
                eq(bookFollows.baselineSha256, fileHash),
                sql`jsonb_array_length(${bookFollows.chapters}) > 0 and
                jsonb_path_query_array(${bookFollows.chapters}, '$[*].id') <> ${JSON.stringify(chapters.map((chapter) => chapter.id))}::jsonb`,
              ),
            )
            .limit(1);
          if (conflicting) throw new ConflictException('本地文件发生变化，请重新核对目录映射');
        }
        if (old?.verified && old.fileHash !== fileHash && !allowCorrection) throw new ConflictException('本地文件发生变化，请重新核对目录映射');
        const aliases = correcting
          ? []
          : [...new Set([...(old?.aliases ?? []), ...(old?.sourceTitle && old.sourceTitle !== catalog.title ? [old.sourceTitle] : [])])].slice(-20);
        const observed = { sourceBookId: catalog.sourceBookId, sourceTitle: catalog.title, status: catalog.status, aliases };
        if (old) {
          await tx
            .update(states)
            .set({
              ...observed,
              ...(!old.verified || old.fileHash !== fileHash ? { fileHash, verifiedChapters: chapters } : {}),
              updatedAt: new Date(),
            })
            .where(eq(states.fileId, fileId));
        } else {
          await tx.insert(states).values({ bookId, fileId, provider: catalog.provider, ...observed, fileHash, verifiedChapters: chapters });
        }
      }),
    );
  }

  async applied(bookId: number, fileId: number, fileHash: string, verifiedChapters: FollowChapterSnapshot[]) {
    return this.mutate('book_source.serialization_applied', `bookId=${bookId} fileId=${fileId}`, async () => {
      await this.db
        .update(states)
        .set({ revision: sql`${states.revision} + 1`, fileHash, verifiedChapters, updatedAt: new Date() })
        .where(and(eq(states.bookId, bookId), eq(states.fileId, fileId), sql`${states.fileHash} <> ${fileHash}`));
    });
  }

  async rememberAlias(bookId: number, fileId: number, sourceBookId: string, title: string) {
    if (!title || title.length > 1000) return;
    return this.mutate('book_source.serialization_alias', `bookId=${bookId} fileId=${fileId}`, () =>
      this.db.transaction(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(814258, ${fileId})`);
        const [row] = await tx
          .select({ sourceTitle: states.sourceTitle, aliases: states.aliases })
          .from(states)
          .where(and(eq(states.bookId, bookId), eq(states.fileId, fileId), eq(states.sourceBookId, sourceBookId)))
          .limit(1);
        if (row && row.sourceTitle !== title)
          await tx
            .update(states)
            .set({ aliases: [...new Set([...row.aliases, title])].slice(-20) })
            .where(eq(states.fileId, fileId));
      }),
    );
  }

  async query(bookIds: number[], user: RequestUser): Promise<BookSerializationBadge[]> {
    if (!bookIds.length) return [];
    await this.books.resolveSelectionToIds({ bookIds }, user);
    const rows = await this.db
      .selectDistinctOn([states.bookId], {
        bookId: states.bookId,
        fileId: states.fileId,
        status: sql<SerializationStatus>`coalesce(${bookFollows.statusOverride}, ${states.status})`,
        revision: states.revision,
        fileHash: states.fileHash,
        seen: reads.seenRevision,
      })
      .from(states)
      .leftJoin(reads, and(eq(reads.fileId, states.fileId), eq(reads.userId, user.id)))
      .leftJoin(bookFollows, and(eq(bookFollows.fileId, states.fileId), eq(bookFollows.userId, user.id)))
      .where(inArray(states.bookId, bookIds))
      .orderBy(states.bookId, desc(states.updatedAt), desc(states.fileId))
      .limit(bookIds.length);
    const result = new Map<number, BookSerializationBadge>();
    for (const row of rows)
      if (!result.has(row.bookId))
        result.set(row.bookId, {
          viewerId: user.id,
          bookId: row.bookId,
          fileId: row.fileId,
          status: row.status,
          revision: row.revision,
          fileHash: row.fileHash,
          unreadUpdate: row.revision > (row.seen ?? 0),
        });
    return [...result.values()];
  }

  async acknowledge(dto: BookSerializationReadRequest, user: RequestUser) {
    if (dto.viewerId !== user.id) throw new ForbiddenException();
    const file = await this.books.verifyFileAccess(dto.fileId, user);
    const [state] = await this.db
      .select({ fileId: states.fileId })
      .from(states)
      .where(and(eq(states.fileId, dto.fileId), eq(states.bookId, file.bookId), eq(states.revision, dto.revision), eq(states.fileHash, dto.fileHash)))
      .limit(1);
    if (state)
      await this.db
        .insert(reads)
        .values({ userId: user.id, fileId: dto.fileId, seenRevision: dto.revision })
        .onConflictDoUpdate({
          target: [reads.userId, reads.fileId],
          set: { seenRevision: sql`greatest(${reads.seenRevision}, ${dto.revision})`, seenAt: new Date() },
        });
    return this.query([file.bookId], user);
  }
}
