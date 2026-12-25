import { BadRequestException, NotFoundException, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';

import type { RequestUser } from '../../common/types/request-user';
import { BookService } from '../book/book.service';
import { AbsCatalogParams, AbsCatalogQuery, catalogFilter, catalogPage } from './abs-catalog.dto';
import { AbsCatalogRepository } from './abs-catalog.repository';
import { AbsCatalogService } from './abs-catalog.service';

const user = { id: 17 } as RequestUser;
const date = new Date('2026-06-10T00:00:00Z');
const row = {
  id: 33,
  libraryId: 4,
  folderId: 2,
  addedAt: date,
  updatedAt: date,
  title: 'The River',
  authors: [{ id: '41', name: 'R.A.' }],
  narrators: ['K.A.'],
  series: [{ id: '27', name: 'Tracks', sequence: '1' }],
  genres: ['Fantasy'],
  tags: ['New'],
  publishedYear: 2025,
  coverSource: 'custom',
  chapterCount: 10,
  audio: { numTracks: 1, numFiles: 2, size: 16000, duration: 120 },
};
const scope = { userId: 17 };
const author = { id: 41, name: 'R.A.', numBooks: 1, total: 1, addedAt: date, updatedAt: date };
const series = { id: 27, name: 'Tracks', numBooks: 1, bookIds: [33], total: 1, addedAt: date, updatedAt: date, totalDuration: 120 };

async function setup() {
  const repo = {
    scope: vi.fn().mockResolvedValue(scope),
    libraries: vi.fn().mockResolvedValue([{ id: 4, name: 'Audio', folderIds: [2], displayOrder: 0, createdAt: date, updatedAt: date }]),
    hasBook: vi.fn().mockResolvedValue(true),
    byIds: vi.fn().mockResolvedValue([row]),
    items: vi.fn().mockResolvedValue({ total: 1, rows: [row] }),
    authors: vi.fn().mockResolvedValue([author]),
    series: vi.fn().mockResolvedValue([series]),
    tagNames: vi.fn().mockResolvedValue([{ name: 'New' }]),
    filterValues: vi.fn().mockResolvedValue({ tags: ['New'] }),
  };
  const books = { getCoverPath: vi.fn().mockResolvedValue('/tmp/cover.jpg') };
  const module = await Test.createTestingModule({
    providers: [
      { provide: AbsCatalogRepository, useValue: repo },
      { provide: BookService, useValue: books },
      {
        provide: AbsCatalogService,
        inject: [AbsCatalogRepository, BookService],
        useFactory: (db: AbsCatalogRepository, service: BookService) => new AbsCatalogService(db, service, { basePath: '', transcodeEnabled: false }),
      },
    ],
  }).compile();
  return { service: module.get(AbsCatalogService), repo, books };
}

describe('Audiobookshelf catalog', () => {
  it('validates decimal ids and zero-based page inputs, including the ABS no-limit sentinel', async () => {
    const pipe = new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true });
    const params = { type: 'param', metatype: AbsCatalogParams } as const;
    await expect(pipe.transform({ id: '17' }, params)).resolves.toMatchObject({ id: 17 });
    for (const id of ['0', '0x11', '1.2', '2147483648', 'abc'])
      await expect(pipe.transform({ id }, params)).rejects.toBeInstanceOf(BadRequestException);
    const dto = { type: 'query', metatype: AbsCatalogQuery } as const;
    await expect(pipe.transform({ page: '-1' }, dto)).rejects.toBeInstanceOf(BadRequestException);
    const query: AbsCatalogQuery = await pipe.transform({ page: '2', limit: '0', desc: '1', minified: 'true' }, dto);
    expect(catalogPage(query)).toMatchObject({ page: 2, limit: 100, sortDesc: true, minified: true });
    expect(catalogPage({ limit: 99999 }).limit).toBe(100);
  });

  it('decodes ABS filter values and rejects invalid or ambiguous ids', () => {
    expect(catalogFilter('authors.NDE=')).toEqual({ authorId: 41 });
    expect(catalogFilter('series.27')).toEqual({ seriesId: 27 });
    expect(catalogFilter('genres.' + Buffer.from('悬疑').toString('base64url'))).toEqual({ genre: '悬疑' });
    expect(catalogFilter('progress.in-progress')).toEqual({ progress: 'in-progress' });
    expect(catalogFilter('progress.aW4tcHJvZ3Jlc3M=')).toEqual({ progress: 'in-progress' });
    expect(catalogFilter('series.bm8tc2VyaWVz')).toEqual({ noSeries: true });
    expect(catalogFilter('tracks.c2luZ2xl')).toEqual({ tracks: 'single' });
    for (const filter of ['authors.bad', 'series.0', 'series.2147483648', 'bad.X', 'tags.AA=='])
      expect(() => catalogFilter(filter)).toThrow(BadRequestException);
  });

  it('maps libraries and filter data to virtual paths without exposing the NAS layout', async () => {
    const { service, repo } = await setup();
    expect(await service.library(4, user, { include: 'filterdata' })).toMatchObject({
      library: { id: '4', mediaType: 'book', folders: [{ id: '2', libraryId: '4', fullPath: '/audiobooks/2' }] },
      filterdata: { authors: [{ id: '41', name: 'R.A.' }], series: [{ id: '27', name: 'Tracks' }], tags: ['New'] },
    });
    expect(repo.scope).toHaveBeenCalledWith(user, 4);
    repo.libraries.mockResolvedValue([]);
    await expect(service.library(4, user)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('keeps only visible books and restores recent-item order with one batch fetch', async () => {
    const { service, repo } = await setup();
    repo.byIds.mockResolvedValue([row, { ...row, id: 37 }]);
    const items = await service.itemsByIds([37, 99, 33], user);
    expect(items.map((i) => i.id)).toEqual(['37', '33']);
    expect(items[1]).toMatchObject({
      libraryId: '4',
      mediaType: 'book',
      media: {
        duration: 120,
        numTracks: 1,
        numAudioFiles: 2,
        numChapters: 10,
        coverPath: '/api/items/33/cover',
        metadata: { authorName: 'R.A.', seriesName: 'Tracks', narratorName: 'K.A.', publishedYear: '2025' },
      },
    });
    expect(repo.byIds).toHaveBeenCalledTimes(1);
    expect(repo.byIds).toHaveBeenCalledWith(scope, [37, 99, 33]);
    await expect(service.item(99, user)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('applies a series filter in the selected library and emits its matching sequence object', async () => {
    const { service, repo } = await setup();
    const page = await service.items(4, user, { filter: 'series.Mjc=', sort: 'sequence' });
    expect(page.results[0].media.metadata.series).toEqual(row.series[0]);
    expect(repo.items).toHaveBeenCalledWith(scope, expect.objectContaining({ sortBy: 'sequence' }), { seriesId: 27 }, undefined);
    repo.hasBook.mockResolvedValue(false);
    await expect(service.items(5, user, {})).rejects.toBeInstanceOf(NotFoundException);
    expect(repo.items).toHaveBeenCalledTimes(1);
  });

  it('rejects empty searches and groups author, series, book and tag hits', async () => {
    const { service, repo } = await setup();
    await expect(service.search(4, user, { q: ' ' })).rejects.toBeInstanceOf(BadRequestException);
    expect(await service.search(4, user, { q: '  Tracks ' })).toMatchObject({
      book: [{ libraryItem: { id: '33' }, matchKey: 'series', matchText: 'Tracks' }],
      authors: [{ id: '41' }],
      series: [{ id: '27', books: [{ id: '33' }] }],
      tags: ['New'],
    });
    expect(repo.items).toHaveBeenCalledWith(scope, expect.objectContaining({ limit: 12 }), {}, 'Tracks');
  });

  it('scopes author details and does not return inaccessible author or series data', async () => {
    const { service, repo } = await setup();
    expect(await service.author(41, user, { library: 4, include: 'items,series' })).toMatchObject({
      id: '41',
      libraryItems: [{ id: '33' }],
      series: [{ id: '27', items: [{ id: '33', media: { metadata: { series: { id: '27', sequence: '1' } } } }] }],
    });
    expect(repo.scope).toHaveBeenCalledWith(user, 4);
    repo.authors.mockResolvedValue([]);
    repo.series.mockResolvedValue([]);
    await expect(service.author(41, user, {})).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.seriesDetail(27, user, {})).rejects.toBeInstanceOf(NotFoundException);
  });

  it('checks audiobook visibility before reading the audio cover', async () => {
    const { service, repo, books } = await setup();
    repo.hasBook.mockResolvedValueOnce(false);
    await expect(service.cover(33, user)).rejects.toBeInstanceOf(NotFoundException);
    expect(books.getCoverPath).not.toHaveBeenCalled();
    await expect(service.cover(33, user)).resolves.toBe('/tmp/cover.jpg');
    expect(books.getCoverPath).toHaveBeenCalledWith(33, user, { medium: 'audio', size: 'display' });
    books.getCoverPath.mockResolvedValue(null);
    await expect(service.cover(33, user)).rejects.toBeInstanceOf(NotFoundException);
  });
});
