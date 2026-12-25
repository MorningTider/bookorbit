import { Inject, Injectable } from '@nestjs/common';
import { and, asc, count, desc, eq, exists, gt, inArray, lt, or, sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { AUDIO_FORMAT_LIST } from '@bookorbit/types';
import { LibraryScopeService } from '../../common/library-scope/library-scope.service';
import type { RequestUser } from '../../common/types/request-user';
import { accentInsensitiveIlike, buildSearchPattern } from '../../common/utils/accent-insensitive-search.utils';
import { buildContentFilterClauses } from '../../common/utils/content-filter-sql.utils';
import { seriesIndexOrderBy } from '../../common/utils/series-index-sql.utils';
import { DB } from '../../db';
import * as schema from '../../db/schema';
import { absListening } from '../../db/schema/abs-listening';
import {
  audiobookProgress,
  authors,
  bookAuthors,
  bookFiles,
  bookGenres,
  bookMetadata,
  bookNarrators,
  books,
  bookSeries,
  bookSeriesMemberships,
  bookTags,
  genres,
  libraries,
  narrators,
  tags,
} from '../../db/schema';
import type { CatalogFilter, CatalogPage } from './abs-catalog.dto';

type Db = NodePgDatabase<typeof schema>;
type CatalogScope = { visible: SQL; userId: number };
const audioFile = and(eq(bookFiles.bookId, books.id), eq(bookFiles.role, 'content'), inArray(bookFiles.format, [...AUDIO_FORMAT_LIST]));

function visibleAudioBook(db: Db, user: RequestUser, libraryIds: number[] | null) {
  return and(
    eq(books.status, 'present'),
    libraryIds === null ? undefined : inArray(books.libraryId, libraryIds),
    ...(!user.isSuperuser ? buildContentFilterClauses(user.contentFilters, db) : []),
    exists(
      db
        .select({ one: sql`1` })
        .from(bookFiles)
        .where(audioFile),
    ),
  )!;
}

// Match preferredAudioVersion: sibling encodings of the same recording play once.
const stem = sql`left(${bookFiles.absolutePath}, -length(${bookFiles.format}) - 1)`;
const alternateEncodings = sql`count(*) between 2 and ${AUDIO_FORMAT_LIST.length}
  and count(distinct ${bookFiles.format}) = count(*)
  and count(${bookFiles.durationSeconds}) = count(*) and min(${bookFiles.durationSeconds}) > 0
  and max(${bookFiles.durationSeconds}) - min(${bookFiles.durationSeconds}) <= 1
  and bool_and(lower(right(${bookFiles.absolutePath},length(${bookFiles.format}) + 1)) = '.' || ${bookFiles.format})
  and min(${stem}) = max(${stem})`;
const preferredDuration = sql.join(
  AUDIO_FORMAT_LIST.map((format) => sql`max(${bookFiles.durationSeconds}) filter (where ${bookFiles.format} = ${format})`),
  sql`, `,
);
const playbackDuration = sql`case when ${alternateEncodings} then coalesce(${preferredDuration})
  when count(*) = count(nullif(${bookFiles.durationSeconds},0)) then sum(${bookFiles.durationSeconds})
  else coalesce(${bookMetadata.durationSeconds}, sum(${bookFiles.durationSeconds}), 0) end`;
const duration = sql<number>`(select ${playbackDuration} from ${bookFiles} where ${audioFile})`.mapWith(Number);

const itemFields = {
  id: books.id,
  libraryId: books.libraryId,
  folderId: books.libraryFolderId,
  addedAt: books.addedAt,
  updatedAt: books.updatedAt,
  metadataUpdatedAt: bookMetadata.updatedAt,
  title: bookMetadata.title,
  subtitle: bookMetadata.subtitle,
  description: bookMetadata.description,
  publishedYear: bookMetadata.publishedYear,
  publishedDate: bookMetadata.publishedDate,
  publisher: bookMetadata.publisher,
  language: bookMetadata.language,
  isbn: sql<string | null>`coalesce(${bookMetadata.isbn13},${bookMetadata.isbn10})`,
  asin: bookMetadata.audibleId,
  abridged: bookMetadata.abridged,
  coverSource: bookMetadata.coverSource,
  chapterCount: bookMetadata.chapterCount,
  audio: sql<{ size: number; numFiles: number; numTracks: number; duration: number }>`(select json_build_object(
    'size', coalesce(sum(${bookFiles.sizeBytes}),0), 'numFiles', count(*),
    'numTracks',case when ${alternateEncodings} then 1 else count(*) end, 'duration', ${playbackDuration}
  ) from ${bookFiles} where ${audioFile})`,
  authors: sql<
    { id: string; name: string }[]
  >`coalesce((select json_agg(json_build_object('id',${authors.id}::text, 'name',${authors.name}) order by ${bookAuthors.displayOrder},${authors.id})
      from ${bookAuthors} join ${authors} on ${authors.id} = ${bookAuthors.authorId} where ${bookAuthors.bookId} = ${books.id}), '[]'::json)`,
  series: sql<
    { id: string; name: string; sequence: string | null }[]
  >`coalesce((select json_agg(json_build_object('id',${bookSeries.id}::text,'name',${bookSeries.name},'sequence',${bookSeriesMemberships.seriesIndex}) order by ${bookSeriesMemberships.displayOrder})
      from ${bookSeriesMemberships} join ${bookSeries} on ${bookSeries.id} = ${bookSeriesMemberships.seriesId} where ${bookSeriesMemberships.bookId} = ${books.id}), '[]'::json)`,
  narrators: sql<
    string[]
  >`array(select ${narrators.name} from ${bookNarrators} join ${narrators} on ${narrators.id} = ${bookNarrators.narratorId} where ${bookNarrators.bookId} = ${books.id} order by ${bookNarrators.displayOrder},${narrators.id})`,
  genres: sql<
    string[]
  >`array(select ${genres.name} from ${bookGenres} join ${genres} on ${genres.id} = ${bookGenres.genreId} where ${bookGenres.bookId} = ${books.id} order by ${genres.name})`,
  tags: sql<
    string[]
  >`array(select ${tags.name} from ${bookTags} join ${tags} on ${tags.id} = ${bookTags.tagId} where ${bookTags.bookId} = ${books.id} order by ${tags.name})`,
};

function textMatch(value: SQLWrapper, term: string) {
  return accentInsensitiveIlike(value, buildSearchPattern(term));
}

function searchBooks(term: string) {
  return or(
    textMatch(bookMetadata.title, term),
    textMatch(bookMetadata.subtitle, term),
    sql`exists(select 1 from ${bookAuthors} join ${authors} on ${authors.id} = ${bookAuthors.authorId} where ${bookAuthors.bookId} = ${books.id} and ${textMatch(authors.name, term)})`,
    sql`exists(select 1 from ${bookSeriesMemberships} join ${bookSeries} on ${bookSeries.id} = ${bookSeriesMemberships.seriesId} where ${bookSeriesMemberships.bookId} = ${books.id} and ${textMatch(bookSeries.name, term)})`,
    sql`exists(select 1 from ${bookNarrators} join ${narrators} on ${narrators.id} = ${bookNarrators.narratorId} where ${bookNarrators.bookId} = ${books.id} and ${textMatch(narrators.name, term)})`,
  );
}

function bookFilter(scope: CatalogScope, filter: CatalogFilter) {
  const conditions = [scope.visible];
  if (filter.noSeries) conditions.push(sql`not exists(select 1 from ${bookSeriesMemberships} where ${bookSeriesMemberships.bookId} = ${books.id})`);
  if (filter.tracks) {
    const single = sql`(select count(*) = 1 or (${alternateEncodings}) from ${bookFiles} where ${audioFile})`;
    conditions.push(filter.tracks === 'single' ? single : sql`not ${single}`);
  }
  if (filter.authorId)
    conditions.push(
      sql`exists(select 1 from ${bookAuthors} where ${bookAuthors.bookId} = ${books.id} and ${bookAuthors.authorId} = ${filter.authorId})`,
    );
  if (filter.seriesId)
    conditions.push(
      sql`exists(select 1 from ${bookSeriesMemberships} where ${bookSeriesMemberships.bookId} = ${books.id} and ${bookSeriesMemberships.seriesId} = ${filter.seriesId})`,
    );
  if (filter.genre)
    conditions.push(
      sql`exists(select 1 from ${bookGenres} join ${genres} on ${genres.id} = ${bookGenres.genreId} where ${bookGenres.bookId} = ${books.id} and ${genres.name} = ${filter.genre})`,
    );
  if (filter.tag)
    conditions.push(
      sql`exists(select 1 from ${bookTags} join ${tags} on ${tags.id} = ${bookTags.tagId} where ${bookTags.bookId} = ${books.id} and ${tags.name} = ${filter.tag})`,
    );
  if (filter.narrator)
    conditions.push(
      sql`exists(select 1 from ${bookNarrators} join ${narrators} on ${narrators.id} = ${bookNarrators.narratorId} where ${bookNarrators.bookId} = ${books.id} and ${narrators.name} = ${filter.narrator})`,
    );
  if (filter.language) conditions.push(eq(bookMetadata.language, filter.language));
  if (filter.progress) {
    const pct = sql`coalesce((select ${audiobookProgress.percentage} from ${audiobookProgress} where ${audiobookProgress.bookId} = ${books.id} and ${audiobookProgress.userId} = ${scope.userId}),0)`;
    switch (filter.progress) {
      case 'finished':
        conditions.push(sql`${pct} >= 100`);
        break;
      case 'not-finished':
        conditions.push(sql`${pct} < 100`);
        break;
      case 'not-started':
        conditions.push(sql`${pct} = 0`);
        break;
      case 'in-progress':
        conditions.push(sql`${pct} > 0 and ${pct} < 100`);
        break;
    }
  }
  return and(...conditions);
}

function sortColumn(column: SQLWrapper, page: CatalogPage) {
  return sql`${page.sortDesc ? desc(column) : asc(column)} nulls last`;
}

function bookOrder(page: CatalogPage, filter: CatalogFilter) {
  const sort = page.sortBy ?? (filter.seriesId ? 'sequence' : 'media.metadata.title');
  switch (sort) {
    case 'addedAt':
      return [sortColumn(books.addedAt, page)];
    case 'updatedAt':
      return [sortColumn(books.updatedAt, page)];
    case 'media.metadata.authorName':
    case 'media.metadata.authorNameLF':
      return [sortColumn(books.primaryAuthorSortName, page)];
    case 'media.metadata.publishedYear':
      return [sortColumn(bookMetadata.publishedYear, page)];
    case 'media.metadata.publishedDate':
      return [sortColumn(bookMetadata.publishedDate, page)];
    case 'media.duration':
    case 'duration':
      return [sortColumn(duration, page)];
    case 'sequence':
      return seriesIndexOrderBy(filter.seriesId ? bookSeriesMemberships : bookMetadata, page.sortDesc ? 'DESC' : 'ASC');
    default:
      return [sortColumn(bookMetadata.title, page)];
  }
}

@Injectable()
export class AbsCatalogRepository {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly librariesScope: LibraryScopeService,
  ) {}

  async scope(user: RequestUser, libraryId?: number): Promise<CatalogScope> {
    const ids = await this.librariesScope.visibleIdsOrAll(user);
    return { userId: user.id, visible: and(visibleAudioBook(this.db, user, ids), libraryId ? eq(books.libraryId, libraryId) : undefined)! };
  }

  async recentProgress(user: RequestUser, limit: number, libraryId?: number) {
    const scope = await this.scope(user, libraryId);
    return this.db
      .select({
        bookId: books.id,
        percentage: audiobookProgress.percentage,
        positionSeconds: audiobookProgress.positionSeconds,
        capturedAt: audiobookProgress.capturedAt,
        hidden: absListening.hidden,
        startedAt: absListening.startedAt,
      })
      .from(audiobookProgress)
      .innerJoin(books, eq(books.id, audiobookProgress.bookId))
      .leftJoin(absListening, and(eq(absListening.bookId, books.id), eq(absListening.userId, user.id)))
      .where(
        and(
          eq(audiobookProgress.userId, user.id),
          libraryId === undefined ? undefined : sql`${absListening.hidden} is not true`,
          scope.visible,
          libraryId === undefined ? undefined : and(gt(audiobookProgress.percentage, 0), lt(audiobookProgress.percentage, 100)),
        ),
      )
      .orderBy(desc(audiobookProgress.updatedAt), desc(books.id))
      .limit(limit);
  }

  async audioTracks(bookId: number, user: RequestUser) {
    const scope = await this.scope(user);
    return this.db
      .select({ id: bookFiles.id, path: bookFiles.absolutePath })
      .from(books)
      .innerJoin(bookFiles, eq(bookFiles.bookId, books.id))
      .where(and(eq(books.id, bookId), eq(bookFiles.role, 'content'), inArray(bookFiles.format, [...AUDIO_FORMAT_LIST]), scope.visible))
      .limit(20_001);
  }

  async asset(bookId: number, fileId: number, user: RequestUser) {
    const scope = await this.scope(user);
    const [file] = await this.db
      .select({ publicId: bookFiles.publicId, format: bookFiles.format })
      .from(books)
      .innerJoin(bookFiles, eq(bookFiles.bookId, books.id))
      .where(
        and(
          eq(books.id, bookId),
          eq(bookFiles.id, fileId),
          eq(bookFiles.role, 'content'),
          inArray(bookFiles.format, [...AUDIO_FORMAT_LIST]),
          scope.visible,
        ),
      )
      .limit(1);
    return file;
  }

  async libraries(scope: CatalogScope) {
    return this.db
      .select({
        id: libraries.id,
        name: libraries.name,
        displayOrder: libraries.displayOrder,
        createdAt: libraries.createdAt,
        updatedAt: libraries.updatedAt,
        folderIds: sql<number[]>`array_agg(distinct ${books.libraryFolderId} order by ${books.libraryFolderId})`,
      })
      .from(libraries)
      .innerJoin(books, eq(books.libraryId, libraries.id))
      .where(scope.visible)
      .groupBy(libraries.id)
      .orderBy(libraries.displayOrder, libraries.id);
  }

  async hasBook(scope: CatalogScope, bookId?: number) {
    const [row] = await this.db
      .select({ id: books.id })
      .from(books)
      .where(and(scope.visible, bookId === undefined ? undefined : eq(books.id, bookId)))
      .limit(1);
    return Boolean(row);
  }

  async byIds(scope: CatalogScope, ids: number[]) {
    return this.db
      .select(itemFields)
      .from(books)
      .leftJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .where(and(scope.visible, inArray(books.id, ids)));
  }

  async items(scope: CatalogScope, page: CatalogPage, filter: CatalogFilter, term?: string) {
    const where = and(bookFilter(scope, filter), term ? searchBooks(term) : undefined);
    const [totals, rows] = await Promise.all([
      this.db.select({ total: count() }).from(books).leftJoin(bookMetadata, eq(bookMetadata.bookId, books.id)).where(where),
      this.db
        .select(itemFields)
        .from(books)
        .leftJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
        .leftJoin(bookSeriesMemberships, and(eq(bookSeriesMemberships.bookId, books.id), eq(bookSeriesMemberships.seriesId, filter.seriesId ?? 0)))
        .where(where)
        .orderBy(...bookOrder(page, filter), books.id)
        .limit(page.limit)
        .offset(page.limit * page.page),
    ]);
    return { total: totals[0].total, rows };
  }

  async authors(scope: CatalogScope, page: CatalogPage, term?: string, authorId?: number) {
    const order = page.sortBy === 'numBooks' ? count() : authors.name;
    return this.db
      .select({
        id: authors.id,
        name: authors.name,
        description: authors.description,
        numBooks: count(),
        total: sql<number>`count(*) over ()`.mapWith(Number),
        addedAt: sql<Date>`min(${books.addedAt})`.mapWith(books.addedAt),
        updatedAt: sql<Date>`max(${books.updatedAt})`.mapWith(books.updatedAt),
      })
      .from(books)
      .innerJoin(bookAuthors, eq(bookAuthors.bookId, books.id))
      .innerJoin(authors, eq(authors.id, bookAuthors.authorId))
      .where(and(scope.visible, term ? textMatch(authors.name, term) : undefined, authorId ? eq(authors.id, authorId) : undefined))
      .groupBy(authors.id)
      .orderBy(sortColumn(order, page), authors.id)
      .limit(page.limit)
      .offset(page.limit * page.page);
  }

  async series(scope: CatalogScope, page: CatalogPage, filter: CatalogFilter, term?: string, seriesId?: number) {
    const totalDuration = sql<number>`sum(${duration})`.mapWith(Number);
    const sort =
      page.sortBy === 'numBooks'
        ? count()
        : page.sortBy === 'addedAt'
          ? bookSeries.createdAt
          : page.sortBy === 'totalDuration'
            ? totalDuration
            : bookSeries.name;
    const order = sql.join([...seriesIndexOrderBy(bookSeriesMemberships, 'ASC'), books.id], sql`, `);
    // Series pages embed books. Cap the whole page's fan-out and let callers page each series via the items filter.
    const previewLimit = Math.min(100, Math.floor(500 / page.limit));
    return this.db
      .select({
        id: bookSeries.id,
        name: bookSeries.name,
        addedAt: bookSeries.createdAt,
        updatedAt: bookSeries.updatedAt,
        numBooks: count(),
        total: sql<number>`count(*) over ()`.mapWith(Number),
        totalDuration,
        bookIds: sql<number[]>`(array_agg(${books.id} order by ${order}))[1:${previewLimit}]`,
      })
      .from(books)
      .leftJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .innerJoin(bookSeriesMemberships, eq(bookSeriesMemberships.bookId, books.id))
      .innerJoin(bookSeries, eq(bookSeries.id, bookSeriesMemberships.seriesId))
      .where(and(bookFilter(scope, filter), term ? textMatch(bookSeries.name, term) : undefined, seriesId ? eq(bookSeries.id, seriesId) : undefined))
      .groupBy(bookSeries.id)
      .orderBy(sortColumn(sort, page), bookSeries.id)
      .limit(page.limit)
      .offset(page.limit * page.page);
  }

  async tagNames(scope: CatalogScope, page: CatalogPage, term?: string) {
    return this.db
      .selectDistinct({ name: tags.name })
      .from(books)
      .innerJoin(bookTags, eq(bookTags.bookId, books.id))
      .innerJoin(tags, eq(tags.id, bookTags.tagId))
      .where(and(scope.visible, term ? textMatch(tags.name, term) : undefined))
      .orderBy(tags.name)
      .limit(page.limit)
      .offset(page.limit * page.page);
  }

  async filterValues(scope: CatalogScope, page: CatalogPage) {
    const names = (field: typeof genres.name | typeof narrators.name | typeof bookMetadata.language) =>
      this.db.selectDistinct({ name: field }).from(books).$dynamic();
    const [tagRows, genreRows, narratorRows, languageRows] = await Promise.all([
      this.tagNames(scope, page),
      names(genres.name)
        .innerJoin(bookGenres, eq(bookGenres.bookId, books.id))
        .innerJoin(genres, eq(genres.id, bookGenres.genreId))
        .where(scope.visible)
        .orderBy(genres.name)
        .limit(page.limit)
        .offset(page.limit * page.page),
      names(narrators.name)
        .innerJoin(bookNarrators, eq(bookNarrators.bookId, books.id))
        .innerJoin(narrators, eq(narrators.id, bookNarrators.narratorId))
        .where(scope.visible)
        .orderBy(narrators.name)
        .limit(page.limit)
        .offset(page.limit * page.page),
      names(bookMetadata.language)
        .innerJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
        .where(scope.visible)
        .orderBy(bookMetadata.language)
        .limit(page.limit)
        .offset(page.limit * page.page),
    ]);
    return {
      tags: tagRows.map((r) => r.name),
      genres: genreRows.map((r) => r.name),
      narrators: narratorRows.map((r) => r.name),
      languages: languageRows.flatMap((r) => (r.name ? [r.name] : [])),
    };
  }
}
