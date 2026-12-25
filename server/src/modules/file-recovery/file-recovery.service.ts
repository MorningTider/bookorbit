import { ConflictException, ForbiddenException, HttpException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Permission, type RecoveryItem, type RecoveryPage, type RecoveryPreview } from '@bookorbit/types';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, link, lstat, mkdir, unlink } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import { LibraryScopeService } from '../../common/library-scope/library-scope.service';
import { FileLockService } from '../../common/services/file-lock.service';
import { libraryFilePolicy } from '../../common/services/library-file-policy';
import { apiKeyCredentialOf, type RequestUser } from '../../common/types/request-user';
import { fullFileSha256 } from '../../common/utils/full-file-sha256.utils';
import { computeFileHash } from '../../common/utils/file-hash.utils';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import type { fileRecoveryCopies } from '../../db/schema';
import { PathPolicyService } from '../path/path-policy.service';
import { PathService } from '../path/path.service';
import { ImportFileCommitService } from '../upload/import-file-commit.service';
import { RecoveryArchiveService } from './recovery-archive.service';
import { FileRecoveryRepository } from './file-recovery.repository';

function present(copy: typeof fileRecoveryCopies.$inferSelect): RecoveryItem {
  const { id, absolutePath, action, bookId, libraryId, size, savedAt, expiresAt, restoredAt } = copy;
  return {
    id,
    name: basename(absolutePath),
    action,
    bookId,
    libraryId,
    size,
    savedAt: savedAt.toISOString(),
    expiresAt: expiresAt.toISOString(),
    restoredAt: restoredAt?.toISOString() ?? null,
  };
}

@Injectable()
export class FileRecoveryService {
  private readonly log = new Logger(FileRecoveryService.name);
  constructor(
    private readonly repo: FileRecoveryRepository,
    private readonly archive: RecoveryArchiveService,
    private readonly scope: LibraryScopeService,
    private readonly locks: FileLockService,
    private readonly paths: PathPolicyService,
    private readonly writes: PathService,
    private readonly commits: ImportFileCommitService,
  ) {}
  private checkUser(user: RequestUser) {
    const f = user.contentFilters;
    if (
      apiKeyCredentialOf(user) ||
      (!user.isSuperuser &&
        (!user.permissions.includes(Permission.ManageLibraries) ||
          f.includeTagIds.length ||
          f.includeGenreIds.length ||
          f.excludeTagIds.length ||
          f.excludeGenreIds.length))
    )
      throw new ForbiddenException('File recovery requires unrestricted content access and a signed-in library manager');
  }
  configure(user: RequestUser, enabled: boolean) {
    this.checkUser(user);
    return this.repo.setEnabled(user.id, enabled);
  }
  async list(user: RequestUser, before?: number): Promise<RecoveryPage> {
    this.checkUser(user);
    const libraries = await this.scope.editableIds(user);
    const limit = 25;
    const [enabled, rows] = await Promise.all([this.repo.enabled(user.id), this.repo.page(user.id, libraries, before, limit + 1)]);
    return { enabled, items: rows.slice(0, limit).map(present), next: rows.length > limit ? String(rows[limit - 1].sequence) : null };
  }
  private async load(user: RequestUser, id: string) {
    this.checkUser(user);
    const row = await this.repo.get(user.id, id);
    if (!row) throw new NotFoundException('Recovery item unavailable');
    await this.scope.assertLevel(user, row.copy.libraryId, 'editor');
    return row;
  }
  private async blocked(user: RequestUser, copy: typeof fileRecoveryCopies.$inferSelect): Promise<RecoveryPreview['reason']> {
    if (copy.restoredAt) return 'already-restored';
    const permission = copy.action === 'toc' ? Permission.LibraryEditMetadata : Permission.LibraryUpload;
    if (!user.isSuperuser && !user.permissions.includes(permission)) return 'unavailable';
    const { absolutePath, root, id } = copy;
    if (!(await lstat(root)).isDirectory()) return 'unavailable';
    await this.paths.assertWithinRoot(absolutePath, root);
    const current = await lstat(absolutePath).catch((e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') return null;
      throw e;
    });
    const targets = await this.repo.targets([absolutePath]);
    if (copy.action === 'toc') {
      if (
        !current?.isFile() ||
        targets.length !== 1 ||
        targets[0].fileId !== copy.fileId ||
        targets[0].bookId !== copy.bookId ||
        targets[0].folderId !== copy.folderId ||
        !copy.afterSha256 ||
        (await fullFileSha256(absolutePath)) !== copy.afterSha256
      )
        return 'changed';
    } else if (current || (targets.length && !(await this.interruptedDeletion(copy, this.archive.path(copy.id))))) return 'occupied';
    const file = this.archive.path(id);
    if (!(await lstat(file)).isFile() || (await fullFileSha256(file)) !== copy.sha256) return 'missing';
    return null;
  }
  private async interruptedDeletion(copy: typeof fileRecoveryCopies.$inferSelect, path: string) {
    if (copy.action !== 'delete') return false;
    const expected = await this.repo.originalFingerprint(copy);
    return !!expected && (await lstat(path)).isFile() && (await computeFileHash(path)) === expected;
  }
  async preview(user: RequestUser, id: string): Promise<RecoveryPreview> {
    const { copy, library, path, readOnly } = await this.load(user, id);
    const reason = readOnly || copy.root !== path ? 'unavailable' : await this.blocked(user, copy).catch(() => 'unavailable' as const);
    return { ...present(copy), relativePath: relative(copy.root, copy.absolutePath), library, allowed: !reason, reason };
  }
  async restore(user: RequestUser, id: string) {
    const started = Date.now();
    const context = `userId=${user.id} id=${id}`;
    this.log.log(`[recovery.restore] [start] ${context} - checking original location`);
    try {
      return await this.locks.withLock('recovery:' + id, async () => {
        const { copy, readOnly, path } = await this.load(user, id);
        using _write = libraryFilePolicy.beginWrite(copy.libraryId, readOnly);
        using _paths = await this.writes.beginFileWrites([copy.absolutePath], [copy.libraryId]);
        if (path !== copy.root || (await this.blocked(user, copy)) || copy.expiresAt.getTime() <= Date.now())
          throw new ConflictException('The recovery target is no longer available');
        if (copy.action === 'toc' && copy.afterSha256) {
          await this.commits.replace(
            {
              bookId: copy.bookId,
              fileId: copy.fileId,
              expectedSha256: copy.afterSha256,
              incoming: this.archive.path(id),
              format: 'epub',
              expectedLocation: { absolutePath: copy.absolutePath, folderId: copy.folderId, libraryId: copy.libraryId, root: copy.root },
            },
            user,
          );
        } else {
          await this.publish(copy);
        }
        await this.repo.restored(user.id, id);
        this.log.log(`[recovery.restore] [end] ${context} durationMs=${Date.now() - started} restored=1 - file restored`);
        return { restored: true };
      });
    } catch (error) {
      this.log.error(
        `[recovery.restore] [fail] ${context} durationMs=${Date.now() - started} errorClass=${error instanceof Error ? error.name : 'Unknown'} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error))}" - restore failed`,
      );
      if (error instanceof HttpException) throw error;
      throw new ConflictException('Restore failed. Check available space and the target location.');
    }
  }
  private async publish(copy: typeof fileRecoveryCopies.$inferSelect) {
    const { absolutePath, root, id } = copy;
    const folder = dirname(absolutePath);
    await this.paths.assertWithinRoot(folder, root);
    await mkdir(folder, { recursive: true });
    await this.paths.assertWithinRoot(folder, root);
    const staged = join(folder, '.bookorbit-restore-' + randomUUID() + '.tmp');
    await copyFile(this.archive.path(id), staged, constants.COPYFILE_EXCL);
    try {
      if ((await fullFileSha256(staged)) !== copy.sha256) throw new ConflictException('Retained file changed');
      await this.paths.assertWithinRoot(absolutePath, root);
      if ((await this.repo.targets([absolutePath])).length && !(await this.interruptedDeletion(copy, staged)))
        throw new ConflictException('The destination is in use');
      await link(staged, absolutePath);
    } finally {
      await unlink(staged);
    }
  }
}
