/**
 * Cross-library book move end-to-end suite.
 *
 * Unit tests for this feature mock the database, so they cannot catch ordering
 * bugs against real constraints: `book_files_book_folder_consistency_fk`
 * references `books(id, library_folder_id)`, so rewriting a file's folder id
 * before the book row has moved violates it. This suite drives the real
 * endpoints against a real Postgres instance and a real filesystem.
 *
 * Covers:
 *
 *   - Preview classification: ready / already-in-target / collision / ineligible
 *   - Collision kinds: hash duplicate (suggests merge), name clash (suggests keep_both)
 *   - Ineligibility: multi-file book into a book_per_file target
 *   - Warnings: format mismatch, layout change, users losing access
 *   - Execute: row re-parenting, file relocation, preserved user state
 *   - Job bookkeeping in book_move_jobs
 *   - Collision policies: skip / keep_both / merge, and per-book overrides
 *   - Layout transition into a book_per_folder target
 *   - SSE progress framing
 *   - Editor access enforcement on both source and target
 */

import { createHash, randomUUID } from 'crypto';
import { access, copyFile, readFile, unlink } from 'fs/promises';
import { join } from 'path';

import { and, eq, inArray } from 'drizzle-orm';

import type {
  BookComment,
  BookCommentPage,
  BookMovePreviewResult,
  BookMoveProgressEvent,
  BookMoveSummary,
  CreateBookComment,
} from '@bookorbit/types';
import { Permission } from '@bookorbit/types';

import {
  annotations,
  bookFiles,
  bookImportIdentities,
  bookImportReviews,
  bookLinkGroups,
  bookLinks,
  bookMerges,
  bookMoveJobs,
  books,
  bookSourceJobs,
  collectionBooks,
  collections,
  libraries,
  readerPreferences,
  ttsBookPreferences,
  ttsReadingPosition,
  uploadSessions,
  userBookReadAloudSyncSettings,
  userBookStatus,
} from '../src/db/schema';
import { FileEventProcessorService } from '../src/modules/scanner/file-event-processor.service';
import { getActingAdminId } from './e2e/app-harness';
import { createEpubFixture, createM4bFixture, createPdfFixture } from './e2e/metadata-write/metadata-write-fixture-builder';
import {
  authHeader,
  closeMetadataWriteE2EContext,
  createLibraryWithFolder,
  createMetadataWriteE2EContext,
  createUserAndLogin,
  grantLibraryAccess,
  locateBookFileByRelPath,
  triggerAndWaitForLibraryScan,
  type CreatedLibrary,
  type LocatedBookFile,
  type MetadataWriteE2EContext,
} from './e2e/metadata-write/metadata-write-harness';

const SCENARIO_TIMEOUT_MS = 120_000;

describe('Cross-library book move (e2e)', () => {
  let ctx: MetadataWriteE2EContext;
  let adminId: number;

  beforeAll(async () => {
    ctx = await createMetadataWriteE2EContext();
    adminId = await getActingAdminId(ctx);
  }, SCENARIO_TIMEOUT_MS);

  afterAll(async () => {
    await closeMetadataWriteE2EContext(ctx);
  });

  async function pathExists(path: string): Promise<boolean> {
    try {
      await access(path);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Pin the destination naming pattern so expected paths are exact rather than
   * dependent on whatever the instance-wide upload pattern happens to be.
   */
  async function setNamingPattern(libraryId: number, pattern: string): Promise<void> {
    await ctx.db.update(libraries).set({ fileNamingPattern: pattern }).where(eq(libraries.id, libraryId));
  }

  async function createSource(options: { mode?: 'book_per_file' | 'book_per_folder' } = {}): Promise<CreatedLibrary> {
    return createLibraryWithFolder(ctx, { name: `move-src-${randomUUID()}`, mode: options.mode ?? 'book_per_file' });
  }

  async function createTarget(
    options: { mode?: 'book_per_file' | 'book_per_folder'; pattern?: string; allowedFormats?: string[] } = {},
  ): Promise<CreatedLibrary> {
    const mode = options.mode ?? 'book_per_file';
    const library = await createLibraryWithFolder(ctx, {
      name: `move-dst-${randomUUID()}`,
      mode,
      allowedFormats: options.allowedFormats ?? [],
    });
    await setNamingPattern(library.libraryId, options.pattern ?? (mode === 'book_per_folder' ? '{title}/{title}' : '{title}'));
    return library;
  }

  async function seedEpub(library: CreatedLibrary, relPath: string, title: string, uid?: string): Promise<LocatedBookFile> {
    await createEpubFixture(library.folderPath, relPath, { title, uid: uid ?? title });
    await triggerAndWaitForLibraryScan(ctx, library.libraryId);
    return locateBookFileByRelPath(ctx, library.libraryId, relPath);
  }

  /**
   * Seeds a book already sitting on the exact path an incoming book of the same
   * title would resolve to, which is what makes the destination collide. A distinct
   * uid keeps the content hash different so this reads as a name clash rather than
   * a duplicate copy.
   */
  async function seedIncumbent(target: CreatedLibrary, title: string): Promise<LocatedBookFile> {
    return seedEpub(target, `${title}.epub`, title, `${title}-incumbent`);
  }

  /**
   * Places byte-identical copies of one book in both libraries so they share a
   * content hash. The bytes are copied rather than generated twice because the epub
   * archive embeds timestamps, which makes a second generation only usually equal.
   */
  async function seedIdenticalPair(
    source: CreatedLibrary,
    target: CreatedLibrary,
    title: string,
    incomingName = 'incoming.epub',
  ): Promise<{ existing: LocatedBookFile; incoming: LocatedBookFile }> {
    const existingPath = await createEpubFixture(target.folderPath, 'existing.epub', { title, uid: title });
    await copyFile(existingPath, join(source.folderPath, incomingName));

    await triggerAndWaitForLibraryScan(ctx, target.libraryId);
    await triggerAndWaitForLibraryScan(ctx, source.libraryId);

    return {
      existing: await locateBookFileByRelPath(ctx, target.libraryId, 'existing.epub'),
      incoming: await locateBookFileByRelPath(ctx, source.libraryId, incomingName),
    };
  }

  function previewMove(payload: Record<string, unknown>, token = ctx.adminToken) {
    return ctx.app.inject({
      method: 'POST',
      url: '/api/v1/books/move/preview',
      headers: authHeader(token),
      payload,
    });
  }

  function executeMove(payload: Record<string, unknown>, token = ctx.adminToken) {
    return ctx.app.inject({
      method: 'POST',
      url: '/api/v1/books/move',
      headers: authHeader(token),
      payload,
    });
  }

  /** The execute endpoint streams one frame per book plus a final done summary. */
  function parseMoveStream(body: string): { events: BookMoveProgressEvent[]; summary: BookMoveSummary | null } {
    const events: BookMoveProgressEvent[] = [];
    let summary: BookMoveSummary | null = null;

    for (const line of body.split('\n')) {
      if (!line.startsWith('data: ')) continue;
      const event = JSON.parse(line.slice(6)) as BookMoveProgressEvent;
      events.push(event);
      if ('done' in event && event.done === true) {
        const { processed, succeeded, merged, failed, skipped, cancelled } = event;
        summary = { processed, succeeded, merged, failed, skipped, cancelled };
      }
    }

    return { events, summary };
  }

  async function moveAndSummarize(payload: Record<string, unknown>, token = ctx.adminToken): Promise<BookMoveSummary> {
    const response = await executeMove(payload, token);
    expect(response.statusCode).toBe(200);
    const { summary } = parseMoveStream(response.body);
    if (!summary) throw new Error(`Move stream carried no done summary: ${response.body}`);
    return summary;
  }

  async function readBookRow(bookId: number) {
    const [row] = await ctx.db
      .select({ id: books.id, libraryId: books.libraryId, libraryFolderId: books.libraryFolderId, status: books.status })
      .from(books)
      .where(eq(books.id, bookId))
      .limit(1);
    return row ?? null;
  }

  async function readFileRows(bookId: number) {
    return ctx.db
      .select({
        id: bookFiles.id,
        libraryFolderId: bookFiles.libraryFolderId,
        absolutePath: bookFiles.absolutePath,
        relPath: bookFiles.relPath,
      })
      .from(bookFiles)
      .where(eq(bookFiles.bookId, bookId));
  }

  describe('preview', () => {
    it(
      'classifies a movable book as ready and resolves its destination path',
      async () => {
        const src = await createSource();
        const dst = await createTarget();
        const title = `Ready ${randomUUID().slice(0, 8)}`;
        const book = await seedEpub(src, 'inbox/ready.epub', title);

        const response = await previewMove({
          selection: { bookIds: [book.bookId] },
          targetLibraryId: dst.libraryId,
          targetFolderId: dst.libraryFolderId,
        });

        expect(response.statusCode).toBe(201);
        const preview = response.json() as BookMovePreviewResult;

        expect(preview.totalSelected).toBe(1);
        expect(preview.readyCount).toBe(1);
        expect(preview.collisionCount).toBe(0);
        expect(preview.ineligibleCount).toBe(0);
        expect(preview.alreadyInTargetCount).toBe(0);
        expect(preview.targetOrganizationMode).toBe('book_per_file');
        expect(preview.ready[0]).toMatchObject({
          bookId: book.bookId,
          currentPath: book.absolutePath,
          targetPath: join(dst.folderPath, `${title}.epub`),
          layoutChange: null,
        });
        expect(preview.requiresReview).toBe(false);
      },
      SCENARIO_TIMEOUT_MS,
    );

    it(
      'reports books that already live in the target folder',
      async () => {
        const dst = await createTarget();
        const book = await seedEpub(dst, 'resident.epub', `Resident ${randomUUID().slice(0, 8)}`);

        const response = await previewMove({
          selection: { bookIds: [book.bookId] },
          targetLibraryId: dst.libraryId,
          targetFolderId: dst.libraryFolderId,
        });

        expect(response.statusCode).toBe(201);
        const preview = response.json() as BookMovePreviewResult;
        expect(preview.alreadyInTargetCount).toBe(1);
        expect(preview.readyCount).toBe(0);
      },
      SCENARIO_TIMEOUT_MS,
    );

    it(
      'flags an identical copy in the target as a hash duplicate and suggests merge',
      async () => {
        const src = await createSource();
        const dst = await createTarget();
        const title = `Duplicate ${randomUUID().slice(0, 8)}`;
        const { existing, incoming } = await seedIdenticalPair(src, dst, title);

        const response = await previewMove({
          selection: { bookIds: [incoming.bookId] },
          targetLibraryId: dst.libraryId,
          targetFolderId: dst.libraryFolderId,
        });

        expect(response.statusCode).toBe(201);
        const preview = response.json() as BookMovePreviewResult;

        expect(preview.collisionCount).toBe(1);
        expect(preview.collisions[0]).toMatchObject({
          bookId: incoming.bookId,
          kind: 'hash_duplicate',
          existingBookId: existing.bookId,
          suggestedPolicy: 'merge',
        });
        expect(preview.requiresReview).toBe(true);
      },
      SCENARIO_TIMEOUT_MS,
    );

    it(
      'flags a name-only clash as a path collision and offers a keep-both destination',
      async () => {
        const src = await createSource();
        const dst = await createTarget();
        const title = `Clash ${randomUUID().slice(0, 8)}`;

        // Same title (so the resolved destination name matches) but different uid,
        // so the content hashes differ and this is a name clash, not a duplicate.
        const incumbent = await seedIncumbent(dst, title);
        const incoming = await seedEpub(src, 'incoming.epub', title, `${title}-incoming`);

        const response = await previewMove({
          selection: { bookIds: [incoming.bookId] },
          targetLibraryId: dst.libraryId,
          targetFolderId: dst.libraryFolderId,
        });

        expect(response.statusCode).toBe(201);
        const preview = response.json() as BookMovePreviewResult;

        expect(preview.collisionCount).toBe(1);
        const collision = preview.collisions[0];
        expect(collision.bookId).toBe(incoming.bookId);
        // For a book_per_file target the plan's folder key is the destination file
        // path itself, so the folder-owner check reports the clash before the
        // per-file pass gets to it. Both describe the same occupied path.
        expect(collision.kind).toBe('folder_path');
        expect(collision.existingBookId).toBe(incumbent.bookId);
        expect(collision.suggestedPolicy).toBe('keep_both');
        expect(collision.targetPath).toBe(join(dst.folderPath, `${title}.epub`));
        expect(collision.keepBothPath).not.toBe(collision.targetPath);
        expect(collision.keepBothPath.startsWith(dst.folderPath)).toBe(true);
      },
      SCENARIO_TIMEOUT_MS,
    );

    it(
      'marks a multi-file book ineligible for a book_per_file target',
      async () => {
        const src = await createSource({ mode: 'book_per_folder' });
        const dst = await createTarget({ mode: 'book_per_file' });
        const title = `Multi ${randomUUID().slice(0, 8)}`;

        await createEpubFixture(src.folderPath, `${title}/book.epub`, { title, uid: title });
        await createPdfFixture(src.folderPath, `${title}/book.pdf`, title);
        await triggerAndWaitForLibraryScan(ctx, src.libraryId);
        const seeded = await locateBookFileByRelPath(ctx, src.libraryId, `${title}/book.epub`);

        const files = await readFileRows(seeded.bookId);
        expect(files.length).toBeGreaterThan(1);

        const response = await previewMove({
          selection: { bookIds: [seeded.bookId] },
          targetLibraryId: dst.libraryId,
          targetFolderId: dst.libraryFolderId,
        });

        expect(response.statusCode).toBe(201);
        const preview = response.json() as BookMovePreviewResult;

        expect(preview.ineligibleCount).toBe(1);
        expect(preview.ineligible[0]).toMatchObject({
          bookId: seeded.bookId,
          reason: 'multi_file_target_per_file',
        });
        expect(preview.readyCount).toBe(0);
        expect(preview.requiresReview).toBe(true);
      },
      SCENARIO_TIMEOUT_MS,
    );

    it(
      'warns when a moved format is outside the target library allow-list',
      async () => {
        const src = await createSource();
        const dst = await createTarget({ allowedFormats: ['pdf'] });
        const book = await seedEpub(src, 'mismatch.epub', `Mismatch ${randomUUID().slice(0, 8)}`);

        const response = await previewMove({
          selection: { bookIds: [book.bookId] },
          targetLibraryId: dst.libraryId,
          targetFolderId: dst.libraryFolderId,
        });

        expect(response.statusCode).toBe(201);
        const preview = response.json() as BookMovePreviewResult;

        expect(preview.warnings.formatMismatches).toHaveLength(1);
        expect(preview.warnings.formatMismatches[0]).toMatchObject({ bookId: book.bookId, format: 'epub' });
        expect(preview.requiresReview).toBe(true);
      },
      SCENARIO_TIMEOUT_MS,
    );

    it(
      'warns about the layout change when the target organizes book-per-folder',
      async () => {
        const src = await createSource({ mode: 'book_per_file' });
        const dst = await createTarget({ mode: 'book_per_folder' });
        const book = await seedEpub(src, 'flat.epub', `Layout ${randomUUID().slice(0, 8)}`);

        const response = await previewMove({
          selection: { bookIds: [book.bookId] },
          targetLibraryId: dst.libraryId,
          targetFolderId: dst.libraryFolderId,
        });

        expect(response.statusCode).toBe(201);
        const preview = response.json() as BookMovePreviewResult;

        expect(preview.readyCount).toBe(1);
        expect(preview.ready[0].layoutChange).toBe('wrap_into_folder');
        expect(preview.warnings.layout).toMatchObject({ change: 'wrap_into_folder', bookCount: 1 });
        expect(preview.requiresReview).toBe(true);
      },
      SCENARIO_TIMEOUT_MS,
    );

    it(
      'warns about users who lose sight of the books after the move',
      async () => {
        const src = await createSource();
        const dst = await createTarget();
        const book = await seedEpub(src, 'watched.epub', `Access ${randomUUID().slice(0, 8)}`);

        const viewer = await createUserAndLogin(ctx);
        await grantLibraryAccess(ctx, viewer.userId, src.libraryId, 'viewer');

        const response = await previewMove({
          selection: { bookIds: [book.bookId] },
          targetLibraryId: dst.libraryId,
          targetFolderId: dst.libraryFolderId,
        });

        expect(response.statusCode).toBe(201);
        const preview = response.json() as BookMovePreviewResult;

        expect(preview.warnings.accessLosers).toContainEqual({
          userId: viewer.userId,
          username: viewer.username,
          bookCount: 1,
        });
        expect(preview.requiresReview).toBe(true);
      },
      SCENARIO_TIMEOUT_MS,
    );

    it(
      'rejects a target folder that does not exist',
      async () => {
        const src = await createSource();
        const book = await seedEpub(src, 'orphan.epub', `Orphan ${randomUUID().slice(0, 8)}`);

        const response = await previewMove({
          selection: { bookIds: [book.bookId] },
          targetLibraryId: 999_999,
          targetFolderId: 999_999,
        });

        expect(response.statusCode).toBe(404);
      },
      SCENARIO_TIMEOUT_MS,
    );

    it(
      'rejects a query selection that matches no books',
      async () => {
        const empty = await createSource();
        const dst = await createTarget();

        const response = await previewMove({
          selection: { query: { libraryId: empty.libraryId } },
          targetLibraryId: dst.libraryId,
          targetFolderId: dst.libraryFolderId,
        });

        expect(response.statusCode).toBe(400);
      },
      SCENARIO_TIMEOUT_MS,
    );

    it(
      'rejects a selection naming a book that does not exist',
      async () => {
        const dst = await createTarget();

        const response = await previewMove({
          selection: { bookIds: [9_999_999] },
          targetLibraryId: dst.libraryId,
          targetFolderId: dst.libraryFolderId,
        });

        expect(response.statusCode).toBe(404);
      },
      SCENARIO_TIMEOUT_MS,
    );
  });

  describe('execute', () => {
    it(
      'moves the KOReader hash revision of both libraries on, so devices re-read both hash lists',
      async () => {
        const src = await createSource();
        const dst = await createTarget();
        const book = await seedEpub(src, 'revision.epub', `Revision ${randomUUID().slice(0, 8)}`);

        const readRevisions = async () => {
          const rows = await ctx.db
            .select({ id: libraries.id, revision: libraries.koreaderHashRevision })
            .from(libraries)
            .where(inArray(libraries.id, [src.libraryId, dst.libraryId]));
          return new Map(rows.map((row) => [row.id, row.revision]));
        };
        const before = await readRevisions();

        const summary = await moveAndSummarize({
          selection: { bookIds: [book.bookId] },
          targetLibraryId: dst.libraryId,
          targetFolderId: dst.libraryFolderId,
          collisionPolicy: 'suggested',
        });
        expect(summary).toMatchObject({ succeeded: 1, failed: 0 });

        const after = await readRevisions();
        expect(after.get(src.libraryId)).toBeGreaterThan(before.get(src.libraryId)!);
        expect(after.get(dst.libraryId)).toBeGreaterThan(before.get(dst.libraryId)!);
      },
      SCENARIO_TIMEOUT_MS,
    );

    it(
      're-parents the book, relocates the file, and preserves user state',
      async () => {
        const src = await createSource();
        const dst = await createTarget();
        const title = `Moved ${randomUUID().slice(0, 8)}`;
        const book = await seedEpub(src, 'nested/moved.epub', title);
        const originalPath = book.absolutePath;

        const reader = await createUserAndLogin(ctx);
        await ctx.db.insert(userBookStatus).values({ userId: reader.userId, bookId: book.bookId, status: 'reading', source: 'manual' });
        const [annotation] = await ctx.db
          .insert(annotations)
          .values({ userId: reader.userId, bookId: book.bookId, text: 'preserved highlight' })
          .returning({ id: annotations.id });
        const [collection] = await ctx.db
          .insert(collections)
          .values({ userId: reader.userId, name: `collection-${randomUUID()}` })
          .returning({ id: collections.id });
        await ctx.db.insert(collectionBooks).values({ collectionId: collection.id, bookId: book.bookId });

        const summary = await moveAndSummarize({
          selection: { bookIds: [book.bookId] },
          targetLibraryId: dst.libraryId,
          targetFolderId: dst.libraryFolderId,
          collisionPolicy: 'suggested',
        });

        expect(summary).toMatchObject({ processed: 1, succeeded: 1, merged: 0, failed: 0, skipped: 0, cancelled: false });

        // The book row and its file rows must both land in the target folder. If the
        // file row were rewritten first, the composite FK back to books would reject it.
        const row = await readBookRow(book.bookId);
        expect(row).toMatchObject({ libraryId: dst.libraryId, libraryFolderId: dst.libraryFolderId, status: 'present' });

        const expectedPath = join(dst.folderPath, `${title}.epub`);
        const files = await readFileRows(book.bookId);
        expect(files).toHaveLength(1);
        expect(files[0]).toMatchObject({ libraryFolderId: dst.libraryFolderId, absolutePath: expectedPath, relPath: `${title}.epub` });

        expect(await pathExists(expectedPath)).toBe(true);
        expect(await pathExists(originalPath)).toBe(false);

        const [status] = await ctx.db
          .select({ status: userBookStatus.status })
          .from(userBookStatus)
          .where(and(eq(userBookStatus.userId, reader.userId), eq(userBookStatus.bookId, book.bookId)));
        expect(status?.status).toBe('reading');

        const keptAnnotations = await ctx.db.select({ id: annotations.id }).from(annotations).where(eq(annotations.bookId, book.bookId));
        expect(keptAnnotations).toContainEqual({ id: annotation.id });

        const keptCollection = await ctx.db
          .select({ bookId: collectionBooks.bookId })
          .from(collectionBooks)
          .where(and(eq(collectionBooks.collectionId, collection.id), eq(collectionBooks.bookId, book.bookId)));
        expect(keptCollection).toHaveLength(1);
      },
      SCENARIO_TIMEOUT_MS,
    );

    it(
      'records a completed job row carrying the per-status counts',
      async () => {
        const src = await createSource();
        const dst = await createTarget();
        const book = await seedEpub(src, 'job.epub', `Job ${randomUUID().slice(0, 8)}`);

        await moveAndSummarize({
          selection: { bookIds: [book.bookId] },
          targetLibraryId: dst.libraryId,
          targetFolderId: dst.libraryFolderId,
          collisionPolicy: 'suggested',
        });

        const [job] = await ctx.db
          .select()
          .from(bookMoveJobs)
          .where(and(eq(bookMoveJobs.targetLibraryId, dst.libraryId), eq(bookMoveJobs.targetFolderId, dst.libraryFolderId)));

        expect(job).toBeDefined();
        expect(job.status).toBe('completed');
        expect(job.totalBooks).toBe(1);
        expect(job.succeeded).toBe(1);
        expect(job.failed).toBe(0);
        expect(job.sourceLibraryIds).toEqual([src.libraryId]);
        expect(job.finishedAt).not.toBeNull();
      },
      SCENARIO_TIMEOUT_MS,
    );

    it(
      'leaves a colliding book untouched under the skip policy',
      async () => {
        const src = await createSource();
        const dst = await createTarget();
        const title = `Skipped ${randomUUID().slice(0, 8)}`;

        await seedIncumbent(dst, title);
        const incoming = await seedEpub(src, 'incoming.epub', title, `${title}-incoming`);
        const originalPath = incoming.absolutePath;

        const summary = await moveAndSummarize({
          selection: { bookIds: [incoming.bookId] },
          targetLibraryId: dst.libraryId,
          targetFolderId: dst.libraryFolderId,
          collisionPolicy: 'skip',
        });

        // "skip" drops the book from the work list entirely, so nothing is processed.
        expect(summary.succeeded).toBe(0);
        expect(summary.merged).toBe(0);

        const row = await readBookRow(incoming.bookId);
        expect(row?.libraryId).toBe(src.libraryId);
        expect(await pathExists(originalPath)).toBe(true);
      },
      SCENARIO_TIMEOUT_MS,
    );

    it(
      'lands a colliding book beside the incumbent under the keep_both policy',
      async () => {
        const src = await createSource();
        const dst = await createTarget();
        const title = `KeepBoth ${randomUUID().slice(0, 8)}`;

        const existing = await seedIncumbent(dst, title);
        const incoming = await seedEpub(src, 'incoming.epub', title, `${title}-incoming`);

        const previewResponse = await previewMove({
          selection: { bookIds: [incoming.bookId] },
          targetLibraryId: dst.libraryId,
          targetFolderId: dst.libraryFolderId,
        });
        const keepBothPath = (previewResponse.json() as BookMovePreviewResult).collisions[0].keepBothPath;

        const summary = await moveAndSummarize({
          selection: { bookIds: [incoming.bookId] },
          targetLibraryId: dst.libraryId,
          targetFolderId: dst.libraryFolderId,
          collisionPolicy: 'keep_both',
        });

        expect(summary.succeeded).toBe(1);

        const files = await readFileRows(incoming.bookId);
        expect(files[0].absolutePath).toBe(keepBothPath);
        expect(await pathExists(keepBothPath)).toBe(true);

        // The incumbent is untouched.
        expect(await pathExists(existing.absolutePath)).toBe(true);
        const incumbent = await readBookRow(existing.bookId);
        expect(incumbent?.libraryId).toBe(dst.libraryId);
      },
      SCENARIO_TIMEOUT_MS,
    );

    it(
      'replaces the incumbent copy under the merge policy',
      async () => {
        const src = await createSource();
        const dst = await createTarget();
        const title = `Merge ${randomUUID().slice(0, 8)}`;
        const { existing, incoming } = await seedIdenticalPair(src, dst, title);

        const summary = await moveAndSummarize({
          selection: { bookIds: [incoming.bookId] },
          targetLibraryId: dst.libraryId,
          targetFolderId: dst.libraryFolderId,
          collisionPolicy: 'merge',
        });

        expect(summary.merged).toBe(1);
        expect(summary.failed).toBe(0);

        const moved = await readBookRow(incoming.bookId);
        expect(moved?.libraryId).toBe(dst.libraryId);

        // The duplicate row it replaced is gone.
        expect(await readBookRow(existing.bookId)).toBeNull();
      },
      SCENARIO_TIMEOUT_MS,
    );

    it(
      'keeps the replaced copy’s readers on the moved book under the merge policy',
      async () => {
        const src = await createSource();
        const dst = await createTarget();
        const title = `Absorb ${randomUUID().slice(0, 8)}`;
        const { existing, incoming } = await seedIdenticalPair(src, dst, title);

        const reader = await createUserAndLogin(ctx);
        await ctx.db.insert(userBookStatus).values({ userId: reader.userId, bookId: existing.bookId, status: 'read', source: 'manual' });
        await ctx.db.insert(annotations).values({ userId: reader.userId, bookId: existing.bookId, text: 'kept through the move' });
        const [collection] = await ctx.db
          .insert(collections)
          .values({ userId: reader.userId, name: `collection-${randomUUID()}` })
          .returning({ id: collections.id });
        await ctx.db.insert(collectionBooks).values({ collectionId: collection.id, bookId: existing.bookId });

        const summary = await moveAndSummarize({
          selection: { bookIds: [incoming.bookId] },
          targetLibraryId: dst.libraryId,
          targetFolderId: dst.libraryFolderId,
          collisionPolicy: 'merge',
        });

        expect(summary).toMatchObject({ merged: 1, failed: 0 });
        expect(await readBookRow(existing.bookId)).toBeNull();
        expect((await readBookRow(incoming.bookId))?.libraryId).toBe(dst.libraryId);

        const [status] = await ctx.db.select().from(userBookStatus).where(eq(userBookStatus.bookId, incoming.bookId));
        expect(status).toMatchObject({ userId: reader.userId, status: 'read' });
        const notes = await ctx.db.select().from(annotations).where(eq(annotations.bookId, incoming.bookId));
        expect(notes.map((note) => note.text)).toEqual(['kept through the move']);
        const shelved = await ctx.db.select().from(collectionBooks).where(eq(collectionBooks.collectionId, collection.id));
        expect(shelved.map((row) => row.bookId)).toEqual([incoming.bookId]);
        const [alias] = await ctx.db.select().from(bookMerges).where(eq(bookMerges.sourceBookId, existing.bookId));
        expect(alias?.targetBookId).toBe(incoming.bookId);
      },
      SCENARIO_TIMEOUT_MS,
    );

    it(
      'lets a per-book override win over the job-level policy',
      async () => {
        const src = await createSource();
        const dst = await createTarget();
        const title = `Override ${randomUUID().slice(0, 8)}`;

        await seedIncumbent(dst, title);
        const incoming = await seedEpub(src, 'incoming.epub', title, `${title}-incoming`);

        // Job policy says skip; the override says keep_both, so the book still moves.
        const summary = await moveAndSummarize({
          selection: { bookIds: [incoming.bookId] },
          targetLibraryId: dst.libraryId,
          targetFolderId: dst.libraryFolderId,
          collisionPolicy: 'skip',
          overrides: [{ bookId: incoming.bookId, policy: 'keep_both' }],
        });

        expect(summary.succeeded).toBe(1);
        const row = await readBookRow(incoming.bookId);
        expect(row?.libraryId).toBe(dst.libraryId);
      },
      SCENARIO_TIMEOUT_MS,
    );

    it(
      'wraps a flat book into its own folder for a book_per_folder target',
      async () => {
        const src = await createSource({ mode: 'book_per_file' });
        const dst = await createTarget({ mode: 'book_per_folder' });
        const title = `Wrapped ${randomUUID().slice(0, 8)}`;
        const book = await seedEpub(src, 'flat.epub', title);

        const summary = await moveAndSummarize({
          selection: { bookIds: [book.bookId] },
          targetLibraryId: dst.libraryId,
          targetFolderId: dst.libraryFolderId,
          collisionPolicy: 'suggested',
        });

        expect(summary.succeeded).toBe(1);

        const expectedPath = join(dst.folderPath, title, `${title}.epub`);
        const files = await readFileRows(book.bookId);
        expect(files[0].absolutePath).toBe(expectedPath);
        expect(await pathExists(expectedPath)).toBe(true);
      },
      SCENARIO_TIMEOUT_MS,
    );

    it(
      'picks the primary file by the format priority of the library the book moved into',
      async () => {
        const src = await createSource({ mode: 'book_per_folder' });
        const dst = await createTarget({ mode: 'book_per_folder' });
        await ctx.db
          .update(libraries)
          .set({ formatPriority: ['m4b', 'epub'] })
          .where(eq(libraries.id, dst.libraryId));
        const title = `Both formats ${randomUUID().slice(0, 8)}`;
        await createM4bFixture(src.folderPath, `${title}/${title}.m4b`, { title });
        const book = await seedEpub(src, `${title}/${title}.epub`, title);

        const formatOf = async (fileId: number | null) => (await readFileRows(book.bookId)).find((file) => file.id === fileId)?.relPath ?? null;
        const primaryOf = async () =>
          (await ctx.db.select({ primaryFileId: books.primaryFileId }).from(books).where(eq(books.id, book.bookId)))[0]?.primaryFileId ?? null;
        expect(await formatOf(await primaryOf())).toMatch(/\.epub$/);

        const summary = await moveAndSummarize({
          selection: { bookIds: [book.bookId] },
          targetLibraryId: dst.libraryId,
          targetFolderId: dst.libraryFolderId,
          collisionPolicy: 'suggested',
        });

        expect(summary.succeeded).toBe(1);
        expect(await formatOf(await primaryOf())).toMatch(/\.m4b$/);
      },
      SCENARIO_TIMEOUT_MS,
    );

    it(
      'streams one progress frame per book before the done summary',
      async () => {
        const src = await createSource();
        const dst = await createTarget();
        const first = await seedEpub(src, 'first.epub', `Stream A ${randomUUID().slice(0, 8)}`);
        const second = await seedEpub(src, 'second.epub', `Stream B ${randomUUID().slice(0, 8)}`);

        const response = await executeMove({
          selection: { bookIds: [first.bookId, second.bookId] },
          targetLibraryId: dst.libraryId,
          targetFolderId: dst.libraryFolderId,
          collisionPolicy: 'suggested',
        });

        expect(response.statusCode).toBe(200);
        expect(response.headers['content-type']).toContain('text/event-stream');

        const { events, summary } = parseMoveStream(response.body);
        const perBook = events.filter((event) => !('done' in event)) as { bookId: number; status: string }[];

        expect(perBook).toHaveLength(2);
        expect(perBook.map((event) => event.bookId).sort()).toEqual([first.bookId, second.bookId].sort());
        expect(perBook.every((event) => event.status === 'success')).toBe(true);
        expect(summary).toMatchObject({ processed: 2, succeeded: 2 });

        // The done frame is last.
        expect('done' in events[events.length - 1]).toBe(true);
      },
      SCENARIO_TIMEOUT_MS,
    );
  });

  describe.each(['HTTP move', 'scanner unlink'] as const)('duplicate absorption through %s', (entry) => {
    async function prepareDuplicate() {
      const src = await createSource();
      const dst = await createTarget();
      const title = `Duplicate ${randomUUID()}`;
      const scanner = entry === 'scanner unlink';
      const { existing, incoming } = await seedIdenticalPair(src, dst, title, scanner ? 'existing.epub' : 'incoming.epub');
      const owner = { userId: adminId, libraryId: dst.libraryId, folderId: dst.libraryFolderId };

      async function absorb() {
        if (scanner) {
          await unlink(incoming.absolutePath);
          const event = await ctx.app.get(FileEventProcessorService).handleUnlink(incoming.absolutePath, src.libraryId);
          expect(event).toEqual({
            type: 'book-transferred',
            fromLibraryId: src.libraryId,
            toLibraryId: dst.libraryId,
            bookIds: [incoming.bookId],
          });
        } else {
          const summary = await moveAndSummarize({
            selection: { bookIds: [incoming.bookId] },
            targetLibraryId: dst.libraryId,
            targetFolderId: dst.libraryFolderId,
            collisionPolicy: 'merge',
          });
          expect(summary).toMatchObject({ merged: 1, failed: 0 });
        }
        expect(await readBookRow(existing.bookId)).toBeNull();
        expect(await readBookRow(incoming.bookId)).toMatchObject({
          libraryId: dst.libraryId,
          libraryFolderId: dst.libraryFolderId,
          status: 'present',
        });
      }

      // An unlink reuses the exact destination path, so the scanner retires the copy.
      // The HTTP move keeps both files on distinct paths when it absorbs reader data.
      const retainedFileId = scanner ? incoming.bookFileId : existing.bookFileId;
      return { existing, incoming, owner, title, retainedFileId, absorb };
    }

    it(
      'keeps a paragraph discussion and its reply readable by the surviving file anchor when they are the only data',
      async () => {
        const { existing, incoming, retainedFileId, absorb } = await prepareDuplicate();
        const headers = authHeader(ctx.adminToken);
        const cfi = 'epubcfi(/6/2!/4/2/1:0)';
        async function postComment(payload: CreateBookComment) {
          const response = await ctx.app.inject({ method: 'POST', url: `/api/v1/books/${existing.bookId}/comments`, headers, payload });
          expect(response.statusCode, response.body).toBe(201);
          return response.json<BookComment>();
        }
        const root = await postComment({
          clientId: randomUUID(),
          scope: 'paragraph',
          bookFileId: existing.bookFileId,
          cfi,
          chapterHref: 'chapter.xhtml',
          quote: 'Opening paragraph',
          body: 'Discussion on the duplicate',
        });
        const reply = await postComment({ clientId: randomUUID(), parentId: root.id, body: 'Reply on the duplicate' });

        await absorb();

        const query = new URLSearchParams({ bookFileId: String(retainedFileId), scope: 'paragraph', cfi });
        const url = `/api/v1/books/${incoming.bookId}/comments?${query}`;
        const page = await ctx.app.inject({ method: 'GET', url, headers });
        expect(page.statusCode, page.body).toBe(200);
        const surviving = {
          bookId: incoming.bookId,
          bookFileId: retainedFileId,
          scope: 'paragraph',
          chapterHref: root.chapterHref,
          quote: root.quote,
          cfi,
        };
        expect(page.json<BookCommentPage>().items).toMatchObject([
          { ...surviving, id: root.id, userId: root.userId, body: root.body, threadId: null, parentId: null },
        ]);
        const thread = await ctx.app.inject({ method: 'GET', url: `${url}&threadId=${root.id}`, headers });
        expect(thread.statusCode, thread.body).toBe(200);
        expect(thread.json<BookCommentPage>().items).toMatchObject([
          { ...surviving, id: reply.id, userId: reply.userId, body: reply.body, threadId: root.id, parentId: root.id },
        ]);
      },
      SCENARIO_TIMEOUT_MS,
    );

    it(
      'keeps a source identity even without any reading history or download job',
      async () => {
        const { existing, incoming, title, absorb } = await prepareDuplicate();
        const identity = { provider: 'fanqie', providerBookId: String(existing.bookId), originalTitle: title, originalAuthors: ['Fixture author'] };
        await ctx.db.insert(bookImportIdentities).values({ ...identity, bookId: existing.bookId });

        await absorb();

        const identities = await ctx.db.select().from(bookImportIdentities).where(eq(bookImportIdentities.bookId, incoming.bookId));
        expect(identities).toContainEqual(expect.objectContaining(identity));
      },
      SCENARIO_TIMEOUT_MS,
    );

    it.each(['destinationBookId', 'resultBookId'] as const)(
      'retargets an import review linked only by %s',
      async (field) => {
        const { existing, incoming, owner, title, absorb } = await prepareDuplicate();
        const id = randomUUID();
        const status = field === 'destinationBookId' ? 'pending' : 'completed';
        await ctx.db.insert(bookImportReviews).values({
          id,
          ...owner,
          [field]: existing.bookId,
          filename: 'existing.epub',
          stagingPath: join(ctx.fixture.rootPath, id, 'existing.epub'),
          format: 'epub',
          sizeBytes: 1,
          incomingSha256: 'b'.repeat(64),
          identity: { title, authors: [], format: 'epub' },
          status,
          expiresAt: new Date(Date.now() + SCENARIO_TIMEOUT_MS),
        });

        await absorb();

        const [review] = await ctx.db.select().from(bookImportReviews).where(eq(bookImportReviews.id, id));
        expect(review).toMatchObject({ ...owner, status, [field]: incoming.bookId });
      },
      SCENARIO_TIMEOUT_MS,
    );

    it.each(['resultBookId', 'importResolution'] as const)(
      'retargets a source job linked only by %s',
      async (field) => {
        const { existing, incoming, owner, retainedFileId, absorb } = await prepareDuplicate();
        const expectedSha256 = createHash('sha256')
          .update(await readFile(existing.absolutePath))
          .digest('hex');
        const job = { ...owner, sourceBookId: String(existing.bookId), status: field === 'resultBookId' ? 'completed' : 'cancelled' };
        const [inserted] = await ctx.db
          .insert(bookSourceJobs)
          .values({
            ...job,
            resultBookId: field === 'resultBookId' ? existing.bookId : null,
            importResolution:
              field === 'importResolution' ? { action: 'replace', bookId: existing.bookId, fileId: existing.bookFileId, expectedSha256 } : null,
          })
          .returning({ id: bookSourceJobs.id });

        await absorb();

        const [saved] = await ctx.db.select().from(bookSourceJobs).where(eq(bookSourceJobs.id, inserted.id));
        if (field === 'importResolution') {
          const linked = (await readFileRows(incoming.bookId)).find((file) => file.id === retainedFileId);
          expect(linked?.absolutePath).toBe(existing.absolutePath);
        }
        expect(saved).toMatchObject({
          ...job,
          resultBookId: field === 'resultBookId' ? incoming.bookId : null,
          importResolution:
            field === 'importResolution' ? { action: 'replace', bookId: incoming.bookId, fileId: retainedFileId, expectedSha256 } : null,
        });
      },
      SCENARIO_TIMEOUT_MS,
    );

    it(
      'flattens an earlier merge alias without changing its snapshot when it is the only reference',
      async () => {
        const { existing, incoming, owner, absorb } = await prepareDuplicate();
        const sourceBookId = -existing.bookId;
        const snapshot = {
          title: 'Previous edition',
          folderPath: 'previous-edition',
          libraryFolderId: owner.folderId,
          addedAt: null,
          metadata: null,
          lockedFields: [],
          authors: ['Original author'],
          narrators: [],
          series: [],
          genreIds: [],
          tagIds: [],
          providerIds: {},
          coverSlots: [],
          files: [],
        };
        await ctx.db.insert(bookMerges).values({ sourceBookId, targetBookId: existing.bookId, libraryId: owner.libraryId, snapshot });

        await absorb();

        const [alias] = await ctx.db.select().from(bookMerges).where(eq(bookMerges.sourceBookId, sourceBookId));
        expect(alias.targetBookId).toBe(incoming.bookId);
        expect(alias.snapshot).toEqual(snapshot);
      },
      SCENARIO_TIMEOUT_MS,
    );

    it.each(['targetBookId', 'resultBookId'] as const)(
      'retargets an upload session linked only by %s',
      async (field) => {
        const { existing, incoming, owner, absorb } = await prepareDuplicate();
        const id = randomUUID();
        const status = field === 'targetBookId' ? 'receiving' : 'completed';
        await ctx.db.insert(uploadSessions).values({
          id,
          userId: owner.userId,
          idempotencyKey: id,
          targetKind: field === 'targetBookId' ? 'existing_book' : 'library',
          targetLibraryId: owner.libraryId,
          targetFolderId: owner.folderId,
          [field]: existing.bookId,
          filename: 'existing.epub',
          stagingPath: join(ctx.fixture.rootPath, id, 'existing.epub'),
          sizeBytes: 1,
          status,
          expiresAt: new Date(Date.now() + SCENARIO_TIMEOUT_MS),
        });

        await absorb();

        const [session] = await ctx.db.select().from(uploadSessions).where(eq(uploadSessions.id, id));
        expect(session).toMatchObject({ userId: owner.userId, status, [field]: incoming.bookId });
      },
      SCENARIO_TIMEOUT_MS,
    );

    it(
      'keeps the surviving book as lead of a linked group when membership is the only reference',
      async () => {
        const { existing, incoming, owner, absorb } = await prepareDuplicate();
        const [peer] = await ctx.db
          .insert(books)
          .values({ libraryId: owner.libraryId, libraryFolderId: owner.folderId, folderPath: join(ctx.fixture.rootPath, randomUUID()) })
          .returning({ id: books.id });
        const [group] = await ctx.db.insert(bookLinkGroups).values({ leadBookId: existing.bookId }).returning({ id: bookLinkGroups.id });
        await ctx.db.insert(bookLinks).values([existing.bookId, peer.id].map((bookId) => ({ bookId, groupId: group.id })));

        await absorb();

        const [saved] = await ctx.db.select().from(bookLinkGroups).where(eq(bookLinkGroups.id, group.id));
        expect(saved.leadBookId).toBe(incoming.bookId);
        const members = await ctx.db.select().from(bookLinks).where(eq(bookLinks.groupId, group.id));
        expect(new Set(members.map((member) => member.bookId))).toEqual(new Set([incoming.bookId, peer.id]));
      },
      SCENARIO_TIMEOUT_MS,
    );

    it.each([
      { name: 'reader preferences', table: readerPreferences, data: { settings: { fontSize: 17, lineHeight: 1.6 } } },
      { name: 'TTS position', table: ttsReadingPosition, data: { cfi: 'epubcfi(/6/2!/4/2/1:8)', chapterIndex: 0 } },
    ])(
      'keeps $name on the surviving file when it is the only reference',
      async ({ table, data }) => {
        const { existing, incoming, owner, retainedFileId, absorb } = await prepareDuplicate();
        await ctx.db.insert(table).values({ userId: owner.userId, bookFileId: existing.bookFileId, ...data });

        await absorb();

        const rows = await ctx.db
          .select()
          .from(table)
          .where(and(eq(table.userId, owner.userId), eq(table.bookFileId, retainedFileId)));
        expect(rows).toMatchObject([{ userId: owner.userId, bookFileId: retainedFileId, ...data }]);
        expect((await readFileRows(incoming.bookId)).map((file) => file.id)).toContain(retainedFileId);
      },
      SCENARIO_TIMEOUT_MS,
    );

    it.each([
      { name: 'TTS preferences', table: ttsBookPreferences, data: { voiceId: 'custom-voice', speed: 1.25 } },
      { name: 'read-aloud sync mode', table: userBookReadAloudSyncSettings, data: { mode: 'disabled' as const } },
    ])(
      'keeps $name on the surviving book when it is the only reference',
      async ({ table, data }) => {
        const { existing, incoming, owner, absorb } = await prepareDuplicate();
        await ctx.db.insert(table).values({ userId: owner.userId, bookId: existing.bookId, ...data });

        await absorb();

        const rows = await ctx.db
          .select()
          .from(table)
          .where(and(eq(table.userId, owner.userId), eq(table.bookId, incoming.bookId)));
        expect(rows).toMatchObject([{ userId: owner.userId, bookId: incoming.bookId, ...data }]);
      },
      SCENARIO_TIMEOUT_MS,
    );

    it(
      'discards an empty duplicate without a merge alias',
      async () => {
        const { existing, incoming, absorb } = await prepareDuplicate();
        await absorb();
        const aliases = await ctx.db.select().from(bookMerges).where(eq(bookMerges.sourceBookId, existing.bookId));
        expect(aliases).toEqual([]);
        expect((await readFileRows(incoming.bookId)).map((file) => file.id)).toEqual([incoming.bookFileId]);
      },
      SCENARIO_TIMEOUT_MS,
    );
  });

  describe('access control', () => {
    it(
      'refuses a mover without editor access to the source library',
      async () => {
        const src = await createSource();
        const dst = await createTarget();
        const book = await seedEpub(src, 'guarded.epub', `Guarded ${randomUUID().slice(0, 8)}`);

        const mover = await createUserAndLogin(ctx, { permissions: [Permission.LibraryEditMetadata] });
        await grantLibraryAccess(ctx, mover.userId, src.libraryId, 'viewer');
        await grantLibraryAccess(ctx, mover.userId, dst.libraryId, 'editor');

        const response = await executeMove(
          {
            selection: { bookIds: [book.bookId] },
            targetLibraryId: dst.libraryId,
            targetFolderId: dst.libraryFolderId,
            collisionPolicy: 'suggested',
          },
          mover.accessToken,
        );

        expect(response.statusCode).toBe(403);
        const row = await readBookRow(book.bookId);
        expect(row?.libraryId).toBe(src.libraryId);
      },
      SCENARIO_TIMEOUT_MS,
    );

    it(
      'refuses a mover without editor access to the target library',
      async () => {
        const src = await createSource();
        const dst = await createTarget();
        const book = await seedEpub(src, 'guarded-target.epub', `GuardedTarget ${randomUUID().slice(0, 8)}`);

        const mover = await createUserAndLogin(ctx, { permissions: [Permission.LibraryEditMetadata] });
        await grantLibraryAccess(ctx, mover.userId, src.libraryId, 'editor');
        await grantLibraryAccess(ctx, mover.userId, dst.libraryId, 'viewer');

        const response = await executeMove(
          {
            selection: { bookIds: [book.bookId] },
            targetLibraryId: dst.libraryId,
            targetFolderId: dst.libraryFolderId,
            collisionPolicy: 'suggested',
          },
          mover.accessToken,
        );

        expect(response.statusCode).toBe(403);
        const row = await readBookRow(book.bookId);
        expect(row?.libraryId).toBe(src.libraryId);
      },
      SCENARIO_TIMEOUT_MS,
    );
  });
});
