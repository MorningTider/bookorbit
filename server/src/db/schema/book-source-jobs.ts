import { bookImportReviews } from './import-reviews';
import type { GithubSourceFile, ImportResolution } from '@bookorbit/types';
import { sql } from 'drizzle-orm';
import { boolean, check, index, integer, jsonb, pgTable, serial, text, timestamp, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';
import { users } from './auth';
import { libraries, libraryFolders } from './libraries';
import { books } from './books';

export const bookSourceJobs = pgTable(
  'book_source_jobs',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    libraryId: integer('library_id')
      .notNull()
      .references(() => libraries.id, { onDelete: 'cascade' }),
    folderId: integer('folder_id').references(() => libraryFolders.id, { onDelete: 'set null' }),
    sourceBookId: varchar('source_book_id', { length: 25 }).notNull(),
    title: varchar('title', { length: 200 }).notNull().default(''),
    status: varchar('status', { length: 20 }).notNull().default('queued'),
    cancelRequested: boolean('cancel_requested').notNull().default(false),
    autoFollow: boolean('auto_follow').notNull().default(false),
    retryable: boolean('retryable').notNull().default(true),
    attempts: integer('attempts').notNull().default(0),
    resultBookId: integer('result_book_id').references(() => books.id, { onDelete: 'set null' }),
    error: text('error'),
    reviewId: uuid('review_id').references(() => bookImportReviews.id, { onDelete: 'set null' }),
    importResolution: jsonb('import_resolution').$type<ImportResolution>(),
    sourceFile: jsonb('source_file').$type<GithubSourceFile>(),
    workerId: varchar('worker_id', { length: 36 }),
    leaseUntil: timestamp('lease_until', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('book_source_jobs_user_id_idx').on(t.userId, t.id),
    index('book_source_jobs_result_book_idx')
      .on(t.resultBookId)
      .where(sql`${t.resultBookId} is not null`),
    index('book_source_jobs_resolution_book_idx')
      .on(sql`(${t.importResolution}->>'bookId')`)
      .where(sql`${t.importResolution}->>'bookId' is not null`),
    index('book_source_jobs_queue_idx').on(t.status, t.id),
    index('book_source_jobs_user_active_idx')
      .on(t.userId)
      .where(sql`${t.status} in ('queued', 'downloading', 'importing', 'awaiting_choice')`),
    uniqueIndex('book_source_jobs_identity_uidx')
      .on(t.userId, t.libraryId, t.sourceBookId)
      .where(sql`${t.status} in ('queued', 'downloading', 'importing', 'awaiting_choice') or (${t.status} = 'failed' and ${t.retryable} = false)`),
    uniqueIndex('book_source_jobs_worker_uidx')
      .on(t.status)
      .where(sql`${t.status} = 'downloading'`),
    check(
      'book_source_jobs_status_chk',
      sql`${t.status} in ('queued', 'downloading', 'importing', 'completed', 'failed', 'cancelled', 'awaiting_choice')`,
    ),
  ],
);
