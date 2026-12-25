import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  type OnModuleDestroy,
} from '@nestjs/common';
import { DEFAULT_FORMAT_PRIORITY, type LibraryCareFinding, type LibraryCarePage } from '@bookorbit/types';
import { randomUUID } from 'node:crypto';
import { lstat, opendir, realpath } from 'node:fs/promises';
import { basename, extname, join, relative, resolve, sep } from 'node:path';
import { buildNameExcludeMatcher, WALK_MAX_PATH_LENGTH } from '../../common/fs-walk.utils';
import { mapWithConcurrency } from '../../common/utils/batch.utils';
import { LibraryCareRepository } from './library-care.repository';
import { canonicalizeWithExistingAncestor, PathPolicyService } from '../path/path-policy.service';

interface DiskRoot {
  path: string;
  canonical: string;
}
type DiskEntry = { root: string; path: string; issue?: 'unreadable' | 'unchecked' } | null;
interface DiskScan {
  token: string;
  config: string;
  iterator: AsyncGenerator<DiskEntry>;
  busy: boolean;
  timeout?: NodeJS.Timeout;
}
const MAX_BATCH = 128;
const MAX_SCANS = 8;
const MAX_DEPTH = 24;
const DENIED = 'Cannot verify exclusive access to this library folder';

function overlaps(a: string, b: string): boolean {
  const left = a.endsWith(sep) ? a : a + sep;
  const right = b.endsWith(sep) ? b : b + sep;
  return left.startsWith(right) || right.startsWith(left);
}

@Injectable()
export class LibraryCareDiskService implements OnModuleDestroy {
  private readonly scans = new Map<number, DiskScan>();
  constructor(
    private readonly repo: LibraryCareRepository,
    private readonly paths: PathPolicyService,
  ) {}

  async onModuleDestroy() {
    await Promise.all([...this.scans.keys()].map((userId) => this.close(userId)));
  }

  private async close(userId: number) {
    const scan = this.scans.get(userId);
    if (!scan) return;
    this.scans.delete(userId);
    clearTimeout(scan.timeout);
    await scan.iterator.return(undefined);
  }

  private async exclusiveRoots(libraryId: number) {
    const folders = await this.repo.folders(libraryId);
    if (folders.length > 100) throw new ServiceUnavailableException('Too many library folders for a disk check');
    const roots = await mapWithConcurrency(folders, 4, async (folder) => {
      const path = await this.paths.assertWithinBrowseRoot(folder.path);
      const info = await lstat(path, { bigint: true }).catch(() => null);
      if (!info?.isDirectory()) throw new ForbiddenException(DENIED);
      const canonical = await canonicalizeWithExistingAncestor(path);
      return { id: folder.id, path, canonical, identity: `${info.dev}:${info.ino}` };
    });
    if (!roots.length) return roots;

    // Legacy folders can overlap and aliases can change while a cursor is paused.
    let after = 0;
    for (;;) {
      const others = await this.repo.excludedRoots(libraryId, after, MAX_BATCH);
      await mapWithConcurrency(others, 4, async (folder) => {
        const path = resolve(folder.path);
        const canonical = await canonicalizeWithExistingAncestor(path);
        if (roots.some((root) => overlaps(root.path, path) || overlaps(root.canonical, canonical))) throw new ForbiddenException(DENIED);
      });
      if (others.length < MAX_BATCH) return roots;
      after = others.at(-1)!.id;
    }
  }

  async page(userId: number, libraryId: number, cursor?: string): Promise<LibraryCarePage> {
    const settings = await this.repo.findSettings(libraryId);
    if (!settings) throw new NotFoundException('Library not found');
    const roots = await this.exclusiveRoots(libraryId).catch(async (error: unknown) => {
      const active = this.scans.get(userId);
      if (active && active.token === cursor && !active.busy) await this.close(userId);
      throw error;
    });
    const config = JSON.stringify([libraryId, settings, roots]);
    let scan = this.scans.get(userId);
    if (scan?.busy) throw new ConflictException('Disk check already in progress');
    if (cursor !== undefined && (!scan || cursor !== scan.token || scan.config !== config)) throw new ConflictException('Restart this disk check');
    if (!cursor) {
      if (scan) {
        scan.busy = true;
        await this.close(userId);
      }
      if (this.scans.size >= MAX_SCANS || this.scans.has(userId)) throw new ServiceUnavailableException('Another disk check is active');
      const allowed = new Set<string>(DEFAULT_FORMAT_PRIORITY.filter((format) => !settings.allowed.length || settings.allowed.includes(format)));
      scan = {
        token: randomUUID(),
        config,
        iterator: this.walk(roots, allowed, buildNameExcludeMatcher(settings.excluded)),
        busy: false,
      };
      this.scans.set(userId, scan);
    }
    if (!scan) throw new ConflictException('Restart this disk check');
    clearTimeout(scan.timeout);
    scan.busy = true;
    try {
      const entries: NonNullable<DiskEntry>[] = [];
      const items: LibraryCareFinding[] = [];
      let complete = false;
      let checked = 0;
      for (let index = 0; index < MAX_BATCH; index++) {
        const entry = await scan.iterator.next();
        if (entry.done) {
          complete = true;
          break;
        }
        checked++;
        if (entry.value) entries.push(entry.value);
      }
      const candidates = entries.map((row) => row.path);
      const registered = await this.repo.registered(libraryId, candidates);
      if (registered.some((row) => row.path == null)) throw new ForbiddenException(DENIED);
      const seen = new Set(registered.map((row) => row.path));
      for (const entry of entries) {
        if (!seen.has(entry.path))
          items.push({ bookId: null, title: basename(entry.path), path: relative(entry.root, entry.path) || '.', issues: [entry.issue ?? 'orphan'] });
      }
      scan.token = randomUUID();
      if (complete) await this.close(userId);
      else scan.timeout = setTimeout(() => void this.close(userId), 120000).unref();
      return { checked, items, nextCursor: complete ? null : scan.token };
    } catch (error) {
      await this.close(userId);
      throw error;
    } finally {
      scan.busy = false;
    }
  }

  private async *walk(roots: DiskRoot[], allowed: Set<string>, exclude: (name: string) => boolean): AsyncGenerator<DiskEntry> {
    for (const root of roots) yield* this.directory(root, root.path, allowed, exclude, 0);
  }
  private async *directory(
    boundary: DiskRoot,
    path: string,
    allowed: Set<string>,
    exclude: (name: string) => boolean,
    depth: number,
  ): AsyncGenerator<DiskEntry> {
    const root = boundary.path;
    try {
      const canonical = join(boundary.canonical, relative(root, path));
      if ((await realpath(path)) !== canonical) throw new ForbiddenException(DENIED);
      const dir = await opendir(canonical, { bufferSize: 8 });
      if ((await realpath(path).catch(() => null)) !== canonical) {
        await dir.close();
        throw new ForbiddenException(DENIED);
      }
      for await (const item of dir) {
        if (item.name.startsWith('.') || item.name === '@eaDir' || item.name === '#recycle' || item.isSymbolicLink() || exclude(item.name)) {
          yield null;
          continue;
        }
        const full = join(path, item.name);
        if (full.length > WALK_MAX_PATH_LENGTH || (item.isDirectory() && depth >= MAX_DEPTH)) {
          yield { root, path: full, issue: 'unchecked' };
        } else if (item.isDirectory()) {
          yield null;
          yield* this.directory(boundary, full, allowed, exclude, depth + 1);
        } else if (item.isFile() && allowed.has(extname(full).slice(1).toLowerCase())) {
          yield { root, path: full };
        } else yield null;
      }
    } catch (error) {
      if (error instanceof ForbiddenException) throw error;
      yield { root, path, issue: 'unreadable' };
    }
  }
}
