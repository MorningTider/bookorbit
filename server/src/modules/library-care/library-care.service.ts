import { BadRequestException, ForbiddenException, Injectable, Logger } from '@nestjs/common';
import {
  BOOK_REQUEST_FORMATS_BY_MEDIA_KIND,
  isAudioFormat,
  type LibraryCareFinding,
  type LibraryCareIssue,
  type LibraryCarePage,
} from '@bookorbit/types';
import type { SQL } from 'drizzle-orm';
import { lstat } from 'node:fs/promises';
import { basename } from 'node:path';
import { LibraryScopeService } from '../../common/library-scope/library-scope.service';
import type { RequestUser } from '../../common/types/request-user';
import { mapWithConcurrency } from '../../common/utils/batch.utils';
import { assertSourceEpub } from '../../common/utils/epub-validation';
import { LibraryCareRepository } from './library-care.repository';
import { PathPolicyService } from '../path/path-policy.service';
import { LibraryCareDiskService } from './library-care-disk.service';
import type { LibraryCareQuery } from './dto/library-care.dto';

const PAGE_SIZE = 40;
const FILE_BATCH = 20;
const EBOOKS = new Set<string>(BOOK_REQUEST_FORMATS_BY_MEDIA_KIND.ebook);
const MAX_EPUB_SIZE = 64 * 1024 * 1024;
const audioRoot = /^(?:audio[-_ ]?books?|有声(?:书|读物))$/i;
const ebookRoot = /^(?:e[-_ ]?books?|电子书)$/i;

function suggestedRoot(root: string, format: string | null) {
  const name = basename(root);
  const normalized = (format ?? '').toLowerCase();
  if (audioRoot.test(name) && EBOOKS.has(normalized)) return ebookRoot;
  if (ebookRoot.test(name) && isAudioFormat(normalized)) return audioRoot;
  return null;
}

function cursor(value?: string) {
  if (value === undefined) return 0;
  if (!/^[1-9]\d{0,9}$/.test(value) || Number(value) > 2147483647) throw new BadRequestException('Invalid check cursor');
  return Number(value);
}

@Injectable()
export class LibraryCareService {
  private readonly logger = new Logger(LibraryCareService.name);
  constructor(
    private readonly repo: LibraryCareRepository,
    private readonly access: LibraryScopeService,
    private readonly paths: PathPolicyService,
    private readonly disk: LibraryCareDiskService,
  ) {}

  async page(libraryId: number, { scope, cursor: after }: LibraryCareQuery, user: RequestUser): Promise<LibraryCarePage> {
    await this.access.assertLevel(user, libraryId, 'viewer');
    const filters = this.repo.contentFilters(user);
    if (scope === 'disk' && filters.length) throw new ForbiddenException('Cannot inspect unregistered files with content restrictions');
    const started = Date.now();
    const context = `userId=${user.id} libraryId=${libraryId} scope=${scope}`;
    this.logger.debug(`[library.care] [start] ${context} - checking library page`);
    try {
      const result = await (scope === 'disk'
        ? this.disk.page(user.id, libraryId, after)
        : scope === 'moves'
          ? this.history(libraryId, user, after, filters)
          : scope === 'books'
            ? this.inspectBooks(libraryId, user.id, cursor(after), filters)
            : this.inspectFiles(libraryId, user.id, cursor(after), filters));
      this.logger.debug(
        `[library.care] [end] ${context} durationMs=${Date.now() - started} checked=${result.checked} findings=${result.items.length} - library page checked`,
      );
      return result;
    } catch (error) {
      this.logger.warn(
        `[library.care] [fail] ${context} durationMs=${Date.now() - started} errorClass=${error instanceof Error ? error.name : 'Error'} error="Library check failed" - library page not available`,
      );
      throw error;
    }
  }

  private async history(libraryId: number, user: RequestUser, after: string | undefined, filters: SQL[]): Promise<LibraryCarePage> {
    if (after !== undefined && (!/^[1-9]\d{0,15}$/.test(after) || !Number.isSafeInteger(Number(after))))
      throw new BadRequestException('Invalid move cursor');
    const allowed = await this.access.visibleIdsOrAll(user);
    const rows = await this.repo.moves(libraryId, user.id, after, allowed, filters, PAGE_SIZE + 1);
    const items = rows.slice(0, PAGE_SIZE).map((row): LibraryCareFinding => ({
      bookId: row.bookId,
      title: row.title || '#' + row.bookId,
      issues: ['relocated'],
      movedAt: row.createdAt.toISOString(),
      ...(row.current ? { suggestedFolderId: row.from, previousLibraryId: row.previousLibraryId } : {}),
    }));
    return { checked: items.length, items, nextCursor: rows.length > PAGE_SIZE ? String(rows[PAGE_SIZE - 1]!.id) : null };
  }

  private async inspectBooks(libraryId: number, userId: number, after: number, filters: SQL[]): Promise<LibraryCarePage> {
    const rows = await this.repo.books(libraryId, userId, after, filters, PAGE_SIZE + 1);
    const items: LibraryCareFinding[] = [];
    for (const row of rows.slice(0, PAGE_SIZE)) {
      const issues: LibraryCareIssue[] = [];
      if (row.status === 'missing' || !row.primaryFileId) issues.push('missing');
      if (!row.title?.trim() || !row.hasAuthor) issues.push('metadata');
      if (!!row.seriesName?.trim() !== !!row.seriesId || row.seriesId !== row.membershipId || row.index !== row.membershipIndex)
        issues.push('series');
      if (row.needsReview || (row.auto && !row.next)) issues.push('follow');
      if (row.missingTrack) issues.push('progress');
      if (issues.length) items.push({ bookId: row.id, title: row.title?.trim() || '#' + row.id, issues });
    }
    return { items, checked: Math.min(rows.length, PAGE_SIZE), nextCursor: rows.length > PAGE_SIZE ? String(rows[PAGE_SIZE - 1]!.id) : null };
  }

  private async inspectFiles(libraryId: number, userId: number, after: number, filters: SQL[]): Promise<LibraryCarePage> {
    const files = await this.repo.files(libraryId, userId, after, filters, FILE_BATCH + 1);
    const page = files.slice(0, FILE_BATCH);
    const misplaced = [...new Set(page.filter((file) => suggestedRoot(file.root, file.format)).map((file) => file.bookId))];
    const hashes = page.flatMap((item) => (item.hash ? [item.hash] : []));
    const [folders, mixed, duplicates] = await Promise.all([
      misplaced.length ? this.repo.folders(libraryId) : [],
      this.repo.mixedMediaBooks(libraryId, misplaced, filters),
      this.repo.duplicates(libraryId, hashes, filters),
    ]);
    const results = await mapWithConcurrency(page, 2, async (file) => {
      const issues: LibraryCareIssue[] = [];
      const format = (file.format ?? '').toLowerCase();
      const desired = suggestedRoot(file.root, file.format);
      const requiresSplit = mixed.has(file.bookId);
      if (desired) issues.push(requiresSplit ? 'mixedMedia' : 'misplaced');
      if (duplicates.some((match) => match.hash === file.hash && match.size === file.size)) issues.push('duplicate');
      if (
        (file.duration && Math.max(file.trackSeconds ?? 0, file.seconds ?? 0) > file.duration + 1) ||
        (file.pages && file.page && file.page > file.pages) ||
        (file.percentage != null && !Number.isFinite(file.percentage))
      )
        issues.push('progress');
      const problem = await this.inspectPath(file.path, file.root, file.size, format);
      if (problem) issues.push(problem);
      if (!issues.length) return [];
      const targets = desired && !requiresSplit && folders.length <= 100 ? folders.filter((folder) => desired.test(basename(folder.path))) : [];
      return [
        {
          bookId: file.bookId,
          title: file.title || basename(file.path),
          path: file.relative ?? basename(file.path),
          issues,
          ...(targets.length === 1 ? { suggestedFolderId: targets[0]!.id } : {}),
        },
      ];
    });
    return { items: results.flat(), checked: page.length, nextCursor: files.length > FILE_BATCH ? String(page.at(-1)!.id) : null };
  }

  private async inspectPath(path: string, root: string, size: number | null, format: string): Promise<LibraryCareIssue | null> {
    let actual: number;
    try {
      const stat = await lstat(await this.paths.assertWithinRoot(path, root));
      if (!stat.isFile()) return 'unreadable';
      actual = stat.size;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unreadable';
    }
    if (size !== null && size !== actual) return 'changed';
    if (format !== 'epub' && format !== 'kepub') return null;
    if (actual > MAX_EPUB_SIZE) return 'unchecked';
    try {
      await assertSourceEpub(path);
      return null;
    } catch {
      return 'epub';
    }
  }
}
