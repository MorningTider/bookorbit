import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { absMediaConfig } from './abs-media.config';

import type { RequestUser } from '../../common/types/request-user';
import { BookService } from '../book/book.service';
import { AbsCatalogRepository } from './abs-catalog.repository';
import { CATALOG_LIMIT, catalogFilter, catalogPage, type AbsCatalogQuery, type CatalogFilter, type CatalogPage } from './abs-catalog.dto';

type Scope = Awaited<ReturnType<AbsCatalogRepository['scope']>>;
type Book = Awaited<ReturnType<AbsCatalogRepository['byIds']>>[number];
type Author = Awaited<ReturnType<AbsCatalogRepository['authors']>>[number];
type Library = Awaited<ReturnType<AbsCatalogRepository['libraries']>>[number];

function libraryDto(row: Library) {
  const id = String(row.id);
  return {
    id,
    name: row.name,
    folders: row.folderIds.map((folderId) => ({
      id: String(folderId),
      fullPath: `/audiobooks/${folderId}`,
      libraryId: id,
      addedAt: row.createdAt.getTime(),
    })),
    displayOrder: row.displayOrder,
    icon: 'audiobookshelf',
    mediaType: 'book',
    provider: 'audible',
    settings: {
      coverAspectRatio: 1,
      disableWatcher: true,
      skipMatchingMediaWithAsin: false,
      skipMatchingMediaWithIsbn: false,
      autoScanCronExpression: null,
    },
    createdAt: row.createdAt.getTime(),
    lastUpdate: row.updatedAt.getTime(),
  };
}

function itemDto(row: Book, basePath: string) {
  const id = String(row.id);
  const title = row.title || id;
  const addedAt = row.addedAt.getTime();
  const updatedAt = Math.max(row.updatedAt.getTime(), row.metadataUpdatedAt?.getTime() ?? 0);
  // ABS clients need paths as identifiers, not the server's private filesystem layout.
  return {
    id,
    ino: id,
    libraryId: String(row.libraryId),
    folderId: String(row.folderId),
    path: `/audiobooks/${row.folderId}/${id}`,
    relPath: id,
    isFile: false,
    mtimeMs: updatedAt,
    ctimeMs: addedAt,
    birthtimeMs: addedAt,
    addedAt,
    updatedAt,
    isMissing: false,
    isInvalid: false,
    mediaType: 'book',
    media: {
      id,
      libraryItemId: id,
      metadata: {
        title,
        titleIgnorePrefix: title,
        subtitle: row.subtitle,
        authors: row.authors,
        authorName: row.authors.map((a) => a.name).join(', '),
        narrators: row.narrators,
        narratorName: row.narrators.join(', '),
        series: row.series,
        seriesName: row.series.map((s) => s.name).join(', '),
        genres: row.genres,
        publishedYear: row.publishedYear?.toString() ?? null,
        publishedDate: row.publishedDate,
        publisher: row.publisher,
        description: row.description,
        isbn: row.isbn,
        asin: row.asin,
        language: row.language,
        explicit: false,
        abridged: row.abridged ?? false,
      },
      coverPath: row.coverSource ? `${basePath}/api/items/${id}/cover` : null,
      tags: row.tags,
      numTracks: row.audio.numTracks,
      numAudioFiles: row.audio.numFiles,
      numChapters: row.chapterCount || (row.audio.numTracks > 1 ? row.audio.numTracks : 0),
      duration: row.audio.duration,
      size: row.audio.size,
      ebookFileFormat: null,
    },
    numFiles: row.audio.numFiles,
    size: row.audio.size,
  };
}

function seriesItem(item: ReturnType<typeof itemDto>, seriesId: string) {
  const series = item.media.metadata.series.find((s) => s.id === seriesId);
  return { ...item, media: { ...item.media, metadata: { ...item.media.metadata, series } } };
}

function authorDto(row: Author) {
  return {
    id: String(row.id),
    asin: null,
    name: row.name,
    description: row.description,
    imagePath: null,
    addedAt: row.addedAt.getTime(),
    updatedAt: row.updatedAt.getTime(),
    numBooks: row.numBooks,
  };
}

function searchResult(row: Book, term: string, basePath: string) {
  const libraryItem = itemDto(row, basePath);
  const values = {
    title: row.title,
    subtitle: row.subtitle,
    authors: libraryItem.media.metadata.authorName,
    series: libraryItem.media.metadata.seriesName,
    narrators: libraryItem.media.metadata.narratorName,
  };
  const match = Object.entries(values).find(([, v]) => v?.toLowerCase().includes(term.toLowerCase()));
  return { libraryItem, matchKey: match?.[0] ?? null, matchText: match?.[1] ?? null };
}

@Injectable()
export class AbsCatalogService {
  constructor(
    private readonly repo: AbsCatalogRepository,
    private readonly books: BookService,
    @Inject(absMediaConfig.KEY) private readonly media: ConfigType<typeof absMediaConfig>,
  ) {}

  async libraries(user: RequestUser) {
    return (await this.repo.libraries(await this.repo.scope(user))).map(libraryDto);
  }

  async library(libraryId: number, user: RequestUser, query: AbsCatalogQuery = {}) {
    const scope = await this.repo.scope(user, libraryId);
    const [row] = await this.repo.libraries(scope);
    if (!row) throw new NotFoundException('Library not found');
    const library = libraryDto(row);
    if (!query.include?.split(',').includes('filterdata')) return library;
    return { library, filterdata: await this.filters(scope, catalogPage(query, CATALOG_LIMIT)), issues: 0, numUserPlaylists: 0 };
  }

  private async libraryScope(libraryId: number, user: RequestUser) {
    const scope = await this.repo.scope(user, libraryId);
    if (!(await this.repo.hasBook(scope))) throw new NotFoundException('Library not found');
    return scope;
  }

  async itemsByIds(bookIds: number[], user: RequestUser) {
    if (!bookIds.length) return [];
    const ids = bookIds.slice(0, CATALOG_LIMIT);
    const map = await this.itemMap(await this.repo.scope(user), ids);
    return ids.flatMap((id) => map.get(id) ?? []);
  }

  private async itemMap(scope: Scope, ids: number[]) {
    const rows = ids.length ? await this.repo.byIds(scope, [...new Set(ids)]) : [];
    return new Map(rows.map((row) => [row.id, itemDto(row, this.media.basePath)]));
  }

  async item(bookId: number, user: RequestUser) {
    const [item] = await this.itemsByIds([bookId], user);
    if (!item) throw new NotFoundException('Audiobook not found');
    return item;
  }

  async cover(bookId: number, user: RequestUser) {
    if (!(await this.repo.hasBook(await this.repo.scope(user), bookId))) throw new NotFoundException('Audiobook not found');
    const path = await this.books.getCoverPath(bookId, user, { medium: 'audio', size: 'display' });
    if (!path) throw new NotFoundException('Cover not found');
    return path;
  }

  async items(libraryId: number, user: RequestUser, query: AbsCatalogQuery) {
    const scope = await this.libraryScope(libraryId, user);
    const page = catalogPage(query);
    const filter = catalogFilter(query.filter);
    const { total, rows } = await this.repo.items(scope, page, filter, query.q?.trim());
    const results = rows.map((row) => {
      const item = itemDto(row, this.media.basePath);
      return filter.seriesId ? seriesItem(item, String(filter.seriesId)) : item;
    });
    return { ...page, results, total };
  }

  async authors(libraryId: number, user: RequestUser, query: AbsCatalogQuery) {
    const page = catalogPage(query, CATALOG_LIMIT);
    const rows = await this.repo.authors(await this.libraryScope(libraryId, user), page, query.q?.trim());
    return { ...page, authors: rows.map(authorDto), total: rows[0]?.total ?? 0 };
  }

  async author(authorId: number, user: RequestUser, query: AbsCatalogQuery) {
    const scope = await this.repo.scope(user, query.library);
    const [row] = await this.repo.authors(scope, catalogPage({ limit: 1 }), undefined, authorId);
    if (!row) throw new NotFoundException('Author not found');
    const author = authorDto(row);
    const include = query.include?.split(',');
    if (!include?.includes('items')) return author;
    const page = catalogPage(query);
    const items = await this.repo.items(scope, page, { authorId });
    const series = include.includes('series')
      ? (await this.seriesPage(scope, page, { authorId })).results.map(({ id, name, books }) => ({
          id,
          name,
          items: books.map((book) => seriesItem(book, id)),
        }))
      : undefined;
    return { ...author, libraryItems: items.rows.map((row) => itemDto(row, this.media.basePath)), series };
  }

  private async seriesPage(scope: Scope, page: CatalogPage, filter: CatalogFilter, term?: string, seriesId?: number) {
    const rows = await this.repo.series(scope, page, filter, term, seriesId);
    const items = await this.itemMap(
      scope,
      rows.flatMap((row) => row.bookIds),
    );
    const results = rows.map((row) => ({
      id: String(row.id),
      name: row.name,
      nameIgnorePrefix: row.name,
      description: null,
      addedAt: row.addedAt.getTime(),
      updatedAt: row.updatedAt.getTime(),
      numBooks: row.numBooks,
      totalDuration: row.totalDuration,
      books: row.bookIds.flatMap((id) => items.get(id) ?? []),
    }));
    return { ...page, total: rows[0]?.total ?? 0, results };
  }

  async series(libraryId: number, user: RequestUser, query: AbsCatalogQuery) {
    const scope = await this.libraryScope(libraryId, user);
    return this.seriesPage(scope, catalogPage(query), catalogFilter(query.filter), query.q?.trim());
  }

  async seriesDetail(seriesId: number, user: RequestUser, query: AbsCatalogQuery) {
    const scope = await this.repo.scope(user, query.library);
    const { results } = await this.seriesPage(scope, catalogPage({ limit: 1 }), {}, undefined, seriesId);
    if (!results.length) throw new NotFoundException('Series not found');
    return results[0];
  }

  async search(libraryId: number, user: RequestUser, query: AbsCatalogQuery) {
    const term = query.q?.trim();
    if (!term) throw new BadRequestException('Search query required');
    const scope = await this.libraryScope(libraryId, user);
    const page = catalogPage(query, 12);
    const [items, authors, series, tags] = await Promise.all([
      this.repo.items(scope, page, {}, term),
      this.repo.authors(scope, page, term),
      this.seriesPage(scope, page, {}, term),
      this.repo.tagNames(scope, page, term),
    ]);
    return {
      book: items.rows.map((row) => searchResult(row, term, this.media.basePath)),
      authors: authors.map(authorDto),
      series: series.results,
      tags: tags.map((t) => t.name),
    };
  }

  async filterData(libraryId: number, user: RequestUser, query: AbsCatalogQuery) {
    return this.filters(await this.libraryScope(libraryId, user), catalogPage(query, CATALOG_LIMIT));
  }

  private async filters(scope: Scope, page: CatalogPage) {
    const [authors, series, values] = await Promise.all([
      this.repo.authors(scope, page),
      this.repo.series(scope, page, {}),
      this.repo.filterValues(scope, page),
    ]);
    const name = ({ id, name }: { id: number; name: string }) => ({ id: String(id), name });
    return { ...values, authors: authors.map(name), series: series.map(name) };
  }
}
