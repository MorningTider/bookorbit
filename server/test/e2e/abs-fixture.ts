import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';

import { authors, bookAuthors, bookFiles, bookMetadata, books, bookSeries, bookSeriesMemberships } from '../../src/db/schema';
import {
  createLibraryWithFolder,
  createUserAndLogin,
  grantLibraryAccess,
  type AuthorizationMatrixE2EContext,
} from './authorization-matrix/authorization-matrix-harness';
import { createEpubFixture, createM4bFixture } from './metadata-write/metadata-write-fixture-builder';

export async function seedAbsLibrary(ctx: AuthorizationMatrixE2EContext) {
  const library = await createLibraryWithFolder(ctx, { mode: 'book_per_folder', name: `ABS ${randomUUID()}` });
  const { db } = ctx;
  const { libraryId, libraryFolderId, folderPath } = library;
  const reader = await createUserAndLogin(ctx);
  const peer = await createUserAndLogin(ctx);
  const outsider = await createUserAndLogin(ctx);
  await grantLibraryAccess(ctx, reader.userId, libraryId);
  await grantLibraryAccess(ctx, peer.userId, libraryId);

  const title = '山海夜航';
  const author = `听雨 ${randomUUID()}`;
  const series = `航行记 ${randomUUID()}`;
  const [writer] = await db.insert(authors).values({ name: author }).returning({ id: authors.id });
  const [saga] = await db.insert(bookSeries).values({ name: series, normalizedName: series.toLowerCase() }).returning({ id: bookSeries.id });
  const [book] = await db
    .insert(books)
    .values({ libraryId, libraryFolderId, folderPath: join(folderPath, title), status: 'present' })
    .returning({ id: books.id });
  const bookId = book!.id;
  await db.insert(bookMetadata).values({
    bookId,
    title,
    seriesId: saga!.id,
    seriesName: series,
    seriesIndex: '1',
    durationSeconds: 30,
    chaptersSource: 'embedded',
    chapters: [
      { title: '起航', startMs: 0 },
      { title: '归来', startMs: 12_000 },
    ],
  });
  await db.insert(bookAuthors).values({ bookId, authorId: writer!.id });
  await db.insert(bookSeriesMemberships).values({ bookId, seriesId: saga!.id, seriesIndex: '1' });

  const tracks: Pick<typeof bookFiles.$inferSelect, 'id' | 'absolutePath' | 'sizeBytes'>[] = [];
  for (const [sortOrder, durationSeconds] of [12, 18].entries()) {
    const relPath = `${title}/${sortOrder + 1}.m4b`;
    const absolutePath = await createM4bFixture(folderPath, relPath, { title: `${title} ${sortOrder + 1}`, durationSeconds });
    const file = await stat(absolutePath);
    const [row] = await db
      .insert(bookFiles)
      .values({
        bookId,
        libraryFolderId,
        relPath,
        absolutePath,
        format: 'm4b',
        role: 'content',
        ino: BigInt(file.ino),
        sizeBytes: file.size,
        mtime: file.mtime,
        durationSeconds,
        sortOrder,
      })
      .returning({ id: bookFiles.id });
    tracks.push({ id: row!.id, absolutePath, sizeBytes: file.size });
  }
  await db.update(books).set({ primaryFileId: tracks[0]!.id }).where(eq(books.id, bookId));

  const [ebook] = await db
    .insert(books)
    .values({ libraryId, libraryFolderId, folderPath: join(folderPath, 'text'), status: 'present' })
    .returning({ id: books.id });
  const relPath = 'text/text.epub';
  const absolutePath = await createEpubFixture(folderPath, relPath);
  const file = await stat(absolutePath);
  const [epub] = await db
    .insert(bookFiles)
    .values({
      bookId: ebook!.id,
      libraryFolderId,
      relPath,
      absolutePath,
      format: 'epub',
      role: 'content',
      ino: BigInt(file.ino),
      sizeBytes: file.size,
      mtime: file.mtime,
    })
    .returning({ id: bookFiles.id });
  await db.insert(bookMetadata).values({ bookId: ebook!.id, title: `${title} 电子版` });
  await db.update(books).set({ primaryFileId: epub!.id }).where(eq(books.id, ebook!.id));
  return { libraryId, bookId, ebookId: ebook!.id, folderPath, tracks, reader, peer, outsider, title, author, series };
}
