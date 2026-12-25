import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, gt, inArray, isNull, lt, lte } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { DB } from '../../db';
import type * as schema from '../../db/schema';
import { bookFiles, libraryFolders, libraries, fileRecoveryCopies as copies, fileRecoveryPreferences as preferences } from '../../db/schema';

@Injectable()
export class FileRecoveryRepository {
  constructor(@Inject(DB) private readonly db: NodePgDatabase<typeof schema>) {}
  async enabled(userId: number) {
    const [pref] = await this.db.select({ enabled: preferences.enabled }).from(preferences).where(eq(preferences.userId, userId));
    return pref?.enabled ?? false;
  }
  async setEnabled(userId: number, enabled: boolean) {
    await this.db.insert(preferences).values({ userId, enabled }).onConflictDoUpdate({ target: preferences.userId, set: { enabled } });
    return { enabled };
  }
  targets(paths: string[]) {
    return this.db
      .select({
        fileId: bookFiles.id,
        folderId: bookFiles.libraryFolderId,
        libraryId: libraryFolders.libraryId,
        root: libraryFolders.path,
        absolutePath: bookFiles.absolutePath,
        bookId: bookFiles.bookId,
      })
      .from(bookFiles)
      .innerJoin(libraryFolders, eq(libraryFolders.id, bookFiles.libraryFolderId))
      .where(inArray(bookFiles.absolutePath, paths));
  }
  async originalFingerprint(copy: typeof copies.$inferSelect) {
    const [record] = await this.db
      .select({ hash: bookFiles.fileHash })
      .from(bookFiles)
      .where(
        and(
          eq(bookFiles.id, copy.fileId),
          eq(bookFiles.bookId, copy.bookId),
          eq(bookFiles.libraryFolderId, copy.folderId),
          eq(bookFiles.sizeBytes, copy.size),
          eq(bookFiles.absolutePath, copy.absolutePath),
        ),
      );
    return record?.hash;
  }
  async insert(row: typeof copies.$inferInsert) {
    await this.db.insert(copies).values(row);
  }
  page(userId: number, libraryIds: number[], before: number | undefined, limit: number) {
    return this.db
      .select()
      .from(copies)
      .where(
        and(
          eq(copies.userId, userId),
          inArray(copies.libraryId, libraryIds),
          gt(copies.expiresAt, new Date()),
          before === undefined ? undefined : lt(copies.sequence, before),
        ),
      )
      .orderBy(desc(copies.sequence))
      .limit(limit);
  }
  async get(userId: number, id: string) {
    const [found] = await this.db
      .select({ copy: copies, library: libraries.name, readOnly: libraries.readOnly, path: libraryFolders.path })
      .from(copies)
      .innerJoin(libraries, eq(libraries.id, copies.libraryId))
      .innerJoin(libraryFolders, and(eq(libraryFolders.id, copies.folderId), eq(libraryFolders.libraryId, copies.libraryId)))
      .where(and(eq(copies.id, id), eq(copies.userId, userId), gt(copies.expiresAt, new Date())));
    return found;
  }
  async restored(userId: number, id: string) {
    await this.db
      .update(copies)
      .set({ restoredAt: new Date() })
      .where(and(eq(copies.userId, userId), eq(copies.id, id), isNull(copies.restoredAt)));
  }
  expired(now: Date, after: number) {
    return this.db
      .select({ id: copies.id, sequence: copies.sequence })
      .from(copies)
      .where(and(lte(copies.expiresAt, now), gt(copies.sequence, after)))
      .orderBy(copies.sequence)
      .limit(100);
  }
  async purge(ids: string[], now: Date) {
    if (ids.length) await this.db.delete(copies).where(and(inArray(copies.id, ids), lte(copies.expiresAt, now)));
  }
}
