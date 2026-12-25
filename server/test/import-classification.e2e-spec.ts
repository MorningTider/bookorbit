import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { expect, test, vi } from 'vitest';
import { Permission, type ImportClassificationRule } from '@bookorbit/types';
import { bookGenres, bookMetadata, bookSeriesMemberships, bookTags, genres, libraries, tags } from '../src/db/schema';
import { ImportClassificationService } from '../src/modules/book-metadata-fetch/import-classification.service';
import { catalog, writeBook } from './e2e/follow-fixture';
import {
  authHeader,
  closeReaderStateIsolationE2EContext,
  createLibraryWithFolder,
  createReaderStateIsolationE2EContext,
  createUserAndLogin,
  locateBookByAbsolutePath,
  triggerAndWaitForLibraryScan,
} from './e2e/reader-state-isolation/reader-state-isolation-harness';

test(
  'classifies only new books, preserves series, genre and tag locks and excludes other libraries',
  { timeout: 120000 },
  async ({ onTestFinished }) => {
    const ctx = await createReaderStateIsolationE2EContext({ realMetadata: true });
    onTestFinished(async () => {
      await closeReaderStateIsolationE2EContext(ctx);
      vi.restoreAllMocks();
    });
    const { libraryId, folderPath } = await createLibraryWithFolder(ctx);
    const automation = ctx.app.get(ImportClassificationService);
    const configure = (rules: unknown, token = ctx.adminToken) =>
      ctx.app.inject({
        method: 'PATCH',
        url: '/api/v1/libraries/' + libraryId,
        headers: authHeader(token),
        payload: { importClassification: rules, icon: 'BookOpen' },
      });
    const manager = await createUserAndLogin(ctx, { permissions: [Permission.ManageLibraries] });
    const rules: ImportClassificationRule[] = [
      { field: 'path', contains: 'Story', genres: ['奇幻'], tags: ['收藏'], series: '新系列' },
      { field: 'title', contains: '连载', genres: ['奇幻', '古典'], tags: ['推荐'], series: '备选系列' },
    ];
    expect((await configure(rules, manager.accessToken)).statusCode).toBe(403);
    expect((await configure([{ ...rules[0], contains: '  ' }])).statusCode).toBe(400);
    expect((await configure([{ ...rules[0], series: undefined, genres: [], tags: [] }])).statusCode).toBe(400);
    expect((await configure([...Array.from({ length: 21 }, () => rules[0])])).statusCode).toBe(400);
    const response = await configure(rules);
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json().importClassification).toEqual(rules);
    const path = join(folderPath, 'story.epub');
    await writeBook(path, catalog(2));
    await triggerAndWaitForLibraryScan(ctx, libraryId);
    const { bookId } = await locateBookByAbsolutePath(ctx, path);
    const genresFor = async (id: number) =>
      (
        await ctx.db
          .select({ name: genres.name })
          .from(bookGenres)
          .innerJoin(genres, eq(genres.id, bookGenres.genreId))
          .where(eq(bookGenres.bookId, id))
      )
        .map((row) => row.name)
        .sort();
    const tagsFor = async (id: number) =>
      (await ctx.db.select({ name: tags.name }).from(bookTags).innerJoin(tags, eq(tags.id, bookTags.tagId)).where(eq(bookTags.bookId, id)))
        .map((row) => row.name)
        .sort();
    const memberships = () => ctx.db.select().from(bookSeriesMemberships).where(eq(bookSeriesMemberships.bookId, bookId));
    const metadata = async (id: number) =>
      (await ctx.db.select({ name: bookMetadata.seriesName, id: bookMetadata.seriesId }).from(bookMetadata).where(eq(bookMetadata.bookId, id)))[0]!;
    expect(await genresFor(bookId)).toEqual(['奇幻', '古典'].sort());
    expect(await tagsFor(bookId)).toEqual(['收藏', '推荐'].sort());
    expect((await metadata(bookId)).name).toBe('新系列');
    expect(await memberships()).toMatchObject([{ seriesId: (await metadata(bookId)).id }]);
    const additions: ImportClassificationRule[] = [{ field: 'genre', contains: '奇幻', genres: ['新分类'], tags: ['新标签'], series: '覆盖' }];
    expect((await configure(additions)).statusCode).toBe(200);
    await triggerAndWaitForLibraryScan(ctx, libraryId);
    expect(await tagsFor(bookId)).not.toContain('新标签');
    await ctx.db
      .update(bookMetadata)
      .set({ lockedFields: ['genres', 'tags'] })
      .where(eq(bookMetadata.bookId, bookId));
    await automation.applyToImports(libraryId, [bookId]);
    expect(await genresFor(bookId)).not.toContain('新分类');
    expect(await tagsFor(bookId)).not.toContain('新标签');
    await ctx.db.update(bookMetadata).set({ lockedFields: [] }).where(eq(bookMetadata.bookId, bookId));
    await automation.applyToImports(libraryId, [bookId, bookId]);
    await automation.applyToImports(libraryId, [bookId]);
    expect(await genresFor(bookId)).toEqual(['奇幻', '古典', '新分类'].sort());
    expect(await tagsFor(bookId)).toEqual(['收藏', '推荐', '新标签'].sort());
    expect((await metadata(bookId)).name).toBe('新系列');
    expect(await memberships()).toHaveLength(1);
    const other = await createLibraryWithFolder(ctx);
    const path2 = join(other.folderPath, 'story.epub');
    await writeBook(path2, catalog(3));
    await triggerAndWaitForLibraryScan(ctx, other.libraryId);
    const next = (await locateBookByAbsolutePath(ctx, path2)).bookId;
    await configure(rules);
    await automation.applyToImports(libraryId, [next]);
    expect(await tagsFor(next)).toEqual([]);
    await ctx.db.update(libraries).set({ importClassification: rules, readOnly: true }).where(eq(libraries.id, other.libraryId));
    await automation.applyToImports(other.libraryId, [next]);
    expect(await tagsFor(next)).toEqual([]);
    await ctx.db.update(libraries).set({ readOnly: false }).where(eq(libraries.id, other.libraryId));
    await ctx.db
      .update(bookMetadata)
      .set({ lockedFields: ['seriesIndex'] })
      .where(eq(bookMetadata.bookId, next));
    await automation.applyToImports(other.libraryId, [next]);
    expect((await metadata(next)).name).toBeNull();
    expect(await tagsFor(next)).toContain('收藏');
  },
);
