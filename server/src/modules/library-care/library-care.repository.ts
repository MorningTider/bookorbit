import { Inject, Injectable } from '@nestjs/common';
import { AuditAction, AuditResource, BOOK_REQUEST_FORMATS_BY_MEDIA_KIND } from '@bookorbit/types';
import type { RequestUser } from '../../common/types/request-user';
import { and, desc, lt, eq, gt, inArray, ne, sql, type SQL } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { buildContentFilterClauses } from '../../common/utils/content-filter-sql.utils';
import { DB } from '../../db';
import * as schema from '../../db/schema';
import {
  auditLog,
  audiobookProgress,
  bookAuthors,
  bookFiles,
  bookFollows,
  bookMetadata,
  bookSeriesMemberships,
  books,
  libraryFolders,
  libraries,
  readingProgress,
} from '../../db/schema';

@Injectable()
export class LibraryCareRepository {
  constructor(@Inject(DB) private readonly db: NodePgDatabase<typeof schema>) {}

  contentFilters(user: RequestUser) {
    return buildContentFilterClauses(user.contentFilters, this.db);
  }

  async findSettings(libraryId: number) {
    const [settings] = await this.db
      .select({ allowed: libraries.allowedFormats, excluded: libraries.excludePatterns })
      .from(libraries)
      .where(eq(libraries.id, libraryId));
    return settings;
  }

  async folders(libraryId: number) {
    return this.db
      .select({ id: libraryFolders.id, path: libraryFolders.path })
      .from(libraryFolders)
      .where(eq(libraryFolders.libraryId, libraryId))
      .orderBy(libraryFolders.id)
      .limit(101);
  }

  // All other libraries define exclusion boundaries, even those the caller cannot list.
  async excludedRoots(libraryId: number, after: number, limit: number) {
    return this.db
      .select({ id: libraryFolders.id, path: libraryFolders.path })
      .from(libraryFolders)
      .where(and(ne(libraryFolders.libraryId, libraryId), gt(libraryFolders.id, after)))
      .orderBy(libraryFolders.id)
      .limit(limit);
  }

  async registered(libraryId: number, candidates: string[]) {
    // A file may still be registered to a library whose root has since changed.
    // Signal that conflict without returning any foreign path or book details.
    return candidates.length
      ? await this.db
          .select({ path: sql<string | null>`case when ${books.libraryId} = ${libraryId} then ${bookFiles.absolutePath} end` })
          .from(bookFiles)
          .innerJoin(books, eq(books.id, bookFiles.bookId))
          .where(inArray(bookFiles.absolutePath, candidates))
      : [];
  }
  async moves(libraryId: number, userId: number, after: string | undefined, allowed: number[] | null, filters: SQL[], limit: number) {
    return this.db
      .select({
        id: auditLog.id,
        bookId: books.id,
        title: bookMetadata.title,
        createdAt: auditLog.createdAt,
        previousLibraryId: libraryFolders.libraryId,
        from: libraryFolders.id,
        current: sql<boolean>`${books.libraryFolderId}::text=${auditLog.meta}->>'moveTargetFolderId' and not exists(
        select 1 from ${auditLog} later where later.resource=${auditLog.resource} and later.resource_id=${auditLog.resourceId} and later.action=${auditLog.action}
          and later.id>${auditLog.id} and later.meta ? 'moveTargetFolderId')`,
      })
      .from(auditLog)
      .innerJoin(books, eq(books.id, auditLog.resourceId))
      .leftJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .innerJoin(libraryFolders, sql`${libraryFolders.id}::text=${auditLog.meta}->>'moveSourceFolderId'`)
      .where(
        and(
          eq(auditLog.userId, userId),
          eq(auditLog.resource, AuditResource.Book),
          eq(auditLog.action, AuditAction.BookBulkMoveLibrary),
          eq(books.libraryId, libraryId),
          eq(books.status, 'present'),
          allowed ? inArray(libraryFolders.libraryId, allowed) : undefined,
          after ? lt(auditLog.id, Number(after)) : undefined,
          ...filters,
        ),
      )
      .orderBy(desc(auditLog.id))
      .limit(limit);
  }
  async books(libraryId: number, userId: number, after: number, filters: SQL[], limit: number) {
    return this.db
      .select({
        id: books.id,
        status: books.status,
        primaryFileId: books.primaryFileId,
        title: bookMetadata.title,
        hasAuthor: sql<boolean>`exists(select 1 from ${bookAuthors} where ${bookAuthors.bookId}=${books.id})`,
        seriesName: bookMetadata.seriesName,
        seriesId: bookMetadata.seriesId,
        index: bookMetadata.seriesIndex,
        membershipId: bookSeriesMemberships.seriesId,
        membershipIndex: bookSeriesMemberships.seriesIndex,
        needsReview: bookFollows.reviewReason,
        auto: bookFollows.autoEnabled,
        next: bookFollows.nextCheckAt,
        missingTrack: sql<boolean>`${audiobookProgress.currentFileId} is not null and not exists(select 1 from ${bookFiles} where ${bookFiles.id}=${audiobookProgress.currentFileId} and ${bookFiles.bookId}=${books.id})`,
      })
      .from(books)
      .leftJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .leftJoin(bookSeriesMemberships, and(eq(bookSeriesMemberships.bookId, books.id), eq(bookSeriesMemberships.displayOrder, 0)))
      .leftJoin(bookFollows, and(eq(bookFollows.bookId, books.id), eq(bookFollows.userId, userId)))
      .leftJoin(audiobookProgress, and(eq(audiobookProgress.bookId, books.id), eq(audiobookProgress.userId, userId)))
      .where(and(eq(books.libraryId, libraryId), gt(books.id, after), inArray(books.status, ['present', 'missing']), ...filters))
      .orderBy(books.id)
      .limit(limit);
  }
  async files(libraryId: number, userId: number, after: number, filters: SQL[], limit: number) {
    return this.db
      .select({
        id: bookFiles.id,
        bookId: books.id,
        title: bookMetadata.title,
        root: libraryFolders.path,
        path: bookFiles.absolutePath,
        relative: bookFiles.relPath,
        format: bookFiles.format,
        hash: bookFiles.fileHash,
        size: bookFiles.sizeBytes,
        duration: bookFiles.durationSeconds,
        seconds: readingProgress.positionSeconds,
        trackSeconds: audiobookProgress.positionSeconds,
        page: readingProgress.pageNumber,
        pages: bookMetadata.pageCount,
        percentage: readingProgress.percentage,
      })
      .from(bookFiles)
      .innerJoin(books, eq(books.id, bookFiles.bookId))
      .innerJoin(libraryFolders, and(eq(libraryFolders.id, bookFiles.libraryFolderId), eq(libraryFolders.libraryId, books.libraryId)))
      .leftJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .leftJoin(readingProgress, and(eq(readingProgress.bookFileId, bookFiles.id), eq(readingProgress.userId, userId)))
      .leftJoin(
        audiobookProgress,
        and(eq(audiobookProgress.currentFileId, bookFiles.id), eq(audiobookProgress.bookId, books.id), eq(audiobookProgress.userId, userId)),
      )
      .where(
        and(
          eq(books.libraryId, libraryId),
          gt(bookFiles.id, after),
          eq(bookFiles.role, 'content'),
          inArray(books.status, ['present', 'missing']),
          ...filters,
        ),
      )
      .orderBy(bookFiles.id)
      .limit(limit);
  }
  async mixedMediaBooks(libraryId: number, bookIds: number[], filters: SQL[]) {
    if (!bookIds.length) return new Set<number>();
    const format = sql<string>`lower(${bookFiles.format})`;
    const { ebook, audiobook } = BOOK_REQUEST_FORMATS_BY_MEDIA_KIND;
    const rows = await this.db
      .select({ bookId: books.id })
      .from(books)
      .innerJoin(bookFiles, eq(bookFiles.bookId, books.id))
      .where(and(eq(books.libraryId, libraryId), inArray(books.id, bookIds), eq(bookFiles.role, 'content'), ...filters))
      .groupBy(books.id)
      .having(sql`bool_or(${inArray(format, ebook)}) and bool_or(${inArray(format, audiobook)})`);
    return new Set(rows.map((row) => row.bookId));
  }

  async duplicates(libraryId: number, hashes: string[], filters: SQL[]) {
    return hashes.length
      ? await this.db
          .select({ hash: bookFiles.fileHash, size: bookFiles.sizeBytes })
          .from(bookFiles)
          .innerJoin(books, eq(books.id, bookFiles.bookId))
          .where(
            and(
              eq(books.libraryId, libraryId),
              eq(bookFiles.role, 'content'),
              eq(books.status, 'present'),
              inArray(bookFiles.fileHash, hashes),
              ...filters,
            ),
          )
          .groupBy(bookFiles.fileHash, bookFiles.sizeBytes)
          .having(sql`count(distinct ${books.id}) > 1`)
          .limit(hashes.length)
      : [];
  }
}
