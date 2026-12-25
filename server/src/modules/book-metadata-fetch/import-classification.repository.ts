import { Inject, Injectable } from '@nestjs/common';
import type { ImportClassificationRule } from '@bookorbit/types';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { SeriesIdentityService } from '../../common/services/series-identity.service';
import { DB } from '../../db';
import * as schema from '../../db/schema';
import {
  authors,
  bookAuthors,
  bookFiles,
  bookGenres,
  bookMetadata,
  books,
  bookSeriesMemberships,
  bookTags,
  genres,
  libraries,
  tags,
} from '../../db/schema';
type Db = NodePgDatabase<typeof schema>;
type Executor = Pick<Db, 'insert' | 'select' | 'update'>;
export interface ClassificationPlan {
  bookId: number;
  tags: string[];
  genres: string[];
  series: string | null;
}

@Injectable()
export class ImportClassificationRepository {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly seriesIdentity: SeriesIdentityService,
  ) {}

  async isEnabled(libraryId: number) {
    const [library] = await this.db
      .select({ enabled: sql<boolean>`jsonb_array_length(${libraries.importClassification})>0` })
      .from(libraries)
      .where(and(eq(libraries.id, libraryId), eq(libraries.readOnly, false)));
    return library?.enabled ?? false;
  }

  async applyBatch(
    libraryId: number,
    page: number[],
    plan: (rows: Awaited<ReturnType<ImportClassificationRepository['lockBooks']>>, rules: ImportClassificationRule[]) => ClassificationPlan[],
  ) {
    return this.db.transaction(async (tx) => {
      const [settings] = await tx
        .select({ rules: libraries.importClassification })
        .from(libraries)
        .where(and(eq(libraries.id, libraryId), eq(libraries.readOnly, false)))
        .for('share');
      if (!settings?.rules?.length) return [];
      const plans = plan(await this.lockBooks(tx, libraryId, page), settings.rules);
      if (!plans.length) return [];
      await this.appendLabels(tx, plans, 'genres');
      await this.appendLabels(tx, plans, 'tags');
      await this.assignSeries(tx, plans);
      const changedIds = plans.map((plan) => plan.bookId);
      await tx.update(bookMetadata).set({ updatedAt: new Date() }).where(inArray(bookMetadata.bookId, changedIds));
      return changedIds;
    });
  }
  async lockBooks(tx: Executor, libraryId: number, bookIds: number[]) {
    return tx
      .select({
        bookId: books.id,
        title: bookMetadata.title,
        path: bookFiles.relPath,
        locked: bookMetadata.lockedFields,
        hasSeries: sql<boolean>`${bookMetadata.seriesId} is not null or nullif(trim(${bookMetadata.seriesName}),'') is not null or ${bookMetadata.seriesUnit} = 'issue' or exists(select 1 from ${bookSeriesMemberships} where ${bookSeriesMemberships.bookId}=${books.id})`,
        author: sql<
          string[]
        >`array(select ${authors.name} from ${bookAuthors} join ${authors} on ${authors.id}=${bookAuthors.authorId} where ${bookAuthors.bookId}=${books.id} order by ${bookAuthors.displayOrder} limit 100)`,
        genre: sql<
          string[]
        >`array(select ${genres.name} from ${bookGenres} join ${genres} on ${genres.id}=${bookGenres.genreId} where ${bookGenres.bookId}=${books.id} limit 200)`,
        tags: sql<
          string[]
        >`array(select ${tags.name} from ${bookTags} join ${tags} on ${tags.id}=${bookTags.tagId} where ${bookTags.bookId}=${books.id} limit 200)`,
      })
      .from(books)
      .innerJoin(bookMetadata, eq(books.id, bookMetadata.bookId))
      .leftJoin(bookFiles, and(eq(books.primaryFileId, bookFiles.id), eq(bookFiles.bookId, books.id)))
      .where(and(eq(books.libraryId, libraryId), eq(books.status, 'present'), inArray(books.id, bookIds)))
      .orderBy(books.id)
      .for('update', { of: [books, bookMetadata] });
  }

  private async appendLabels(tx: Executor, plans: ClassificationPlan[], kind: 'genres' | 'tags') {
    const names = [...new Set(plans.flatMap((plan) => plan[kind]))].sort();
    if (!names.length) return;
    const table = kind === 'genres' ? genres : tags;
    await tx
      .insert(table)
      .values(names.map((name) => ({ name })))
      .onConflictDoNothing();
    const labels = await tx.select({ id: table.id, name: table.name }).from(table).where(inArray(table.name, names));
    const byName = new Map(labels.map((label) => [label.name, label.id]));
    if (kind === 'genres') {
      await tx
        .insert(bookGenres)
        .values(plans.flatMap((plan) => plan.genres.map((name) => ({ bookId: plan.bookId, genreId: byName.get(name)! }))))
        .onConflictDoNothing();
    } else {
      await tx
        .insert(bookTags)
        .values(plans.flatMap((plan) => plan.tags.map((name) => ({ bookId: plan.bookId, tagId: byName.get(name)!, origin: 'classification' }))))
        .onConflictDoNothing();
    }
  }

  private async assignSeries(tx: Executor, plans: ClassificationPlan[]) {
    const names = [...new Set(plans.flatMap((plan) => (plan.series ? [plan.series] : [])))].sort();
    for (const seriesName of names) {
      const ids = plans.filter((plan) => plan.series === seriesName).map((plan) => plan.bookId);
      const seriesId = await this.seriesIdentity.resolveSeriesId(seriesName, tx);
      if (!seriesId) continue;
      const members = await tx.update(bookMetadata).set({ seriesName, seriesId }).where(inArray(bookMetadata.bookId, ids)).returning({
        bookId: bookMetadata.bookId,
        seriesUnit: bookMetadata.seriesUnit,
        seriesIndex: bookMetadata.seriesIndex,
        seriesVolumeIndex: bookMetadata.seriesVolumeIndex,
      });
      await tx.insert(bookSeriesMemberships).values(members.map((row) => ({ ...row, seriesId })));
    }
  }
}
