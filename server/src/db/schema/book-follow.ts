import { sql } from 'drizzle-orm';
import { boolean, check, index, integer, jsonb, pgTable, serial, text, timestamp, uniqueIndex, varchar } from 'drizzle-orm/pg-core';
import type { FollowChapterSnapshot, SerializationStatus } from '@bookorbit/types';
import { users } from './auth';
import { books, bookFiles } from './books';

export const bookFollows = pgTable(
  'book_follows',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    bookId: integer('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    fileId: integer('file_id')
      .notNull()
      .references(() => bookFiles.id, { onDelete: 'cascade' }),
    provider: varchar('provider', { length: 30 }).notNull(),
    sourceBookId: varchar('source_book_id', { length: 100 }).notNull(),
    sourceStatus: varchar('source_status', { length: 20 }).$type<SerializationStatus>().notNull().default('unknown'),
    statusOverride: varchar('status_override', { length: 20 }).$type<SerializationStatus>(),
    statusEvidence: varchar('status_evidence', { length: 200 }),
    autoEnabled: boolean('auto_enabled').notNull().default(false),
    checkedAt: timestamp('checked_at', { withTimezone: true }),
    nextCheckAt: timestamp('next_check_at', { withTimezone: true }),
    chapters: jsonb('chapters').$type<FollowChapterSnapshot[]>().notNull().default([]),
    baselineSha256: varchar('baseline_sha256', { length: 64 }),
    availableChapters: integer('available_chapters').notNull().default(0),
    reviewReason: varchar('review_reason', { length: 100 }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('book_follows_user_book_uidx').on(t.userId, t.bookId),
    index('book_follows_book_idx').on(t.bookId),
    index('book_follows_file_idx').on(t.fileId),
    index('book_follows_due_idx')
      .on(t.nextCheckAt, t.id)
      .where(sql`${t.autoEnabled} = true`),
    check(
      'book_follows_status_chk',
      sql`${t.sourceStatus} in ('unknown','ongoing','completed') and (${t.statusOverride} is null or ${t.statusOverride} in ('unknown','ongoing','completed'))`,
    ),
  ],
);

export const bookFollowJobs = pgTable(
  'book_follow_jobs',
  {
    id: serial('id').primaryKey(),
    followId: integer('follow_id')
      .notNull()
      .references(() => bookFollows.id, { onDelete: 'cascade' }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    bookId: integer('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    operation: varchar('operation', { length: 20 }).notNull(),
    status: varchar('status', { length: 20 }).notNull().default('queued'),
    phase: varchar('phase', { length: 20 }).notNull().default('checking'),
    done: integer('done').notNull().default(0),
    total: integer('total'),
    error: text('error'),
    cancelRequested: boolean('cancel_requested').notNull().default(false),
    workerId: varchar('worker_id', { length: 36 }),
    leaseUntil: timestamp('lease_until', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('book_follow_jobs_user_time_idx').on(t.userId, t.updatedAt, t.id),
    index('book_follow_jobs_user_status_time_idx').on(t.userId, t.status, t.updatedAt),
    index('book_follow_jobs_time_idx').on(t.updatedAt, t.id),
    index('book_follow_jobs_follow_idx').on(t.followId),
    index('book_follow_jobs_book_idx').on(t.bookId),
    index('book_follow_jobs_queue_idx').on(t.status, t.id),
    uniqueIndex('book_follow_jobs_active_uidx')
      .on(t.bookId)
      .where(sql`${t.status} in ('queued','running')`),
    check('book_follow_jobs_status_chk', sql`${t.status} in ('queued','running','needs-you','completed','failed','cancelled')`),
    check('book_follow_jobs_operation_chk', sql`${t.operation} in ('check','update','automatic')`),
  ],
);
