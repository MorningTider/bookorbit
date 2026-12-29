import { sql } from 'drizzle-orm';
import { integer, jsonb, pgTable, primaryKey, timestamp, varchar, index } from 'drizzle-orm/pg-core';
import type { FollowChapterSnapshot, SerializationStatus } from '@bookorbit/types';
import { books, bookFiles } from './books';
import { users } from './auth';

export const bookSerialization = pgTable(
  'book_serialization',
  {
    fileId: integer('file_id')
      .primaryKey()
      .references(() => bookFiles.id, { onDelete: 'cascade' }),
    bookId: integer('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    provider: varchar('provider', { length: 30 }).notNull(),
    sourceBookId: varchar('source_book_id', { length: 100 }).notNull(),
    sourceTitle: varchar('source_title', { length: 1000 }).notNull(),
    aliases: jsonb('aliases').$type<string[]>().notNull().default([]),
    status: varchar('status', { length: 20 }).$type<SerializationStatus>().notNull().default('unknown'),
    revision: integer('revision').notNull().default(0),
    verifiedChapters: jsonb('verified_chapters').$type<FollowChapterSnapshot[]>(),
    fileHash: varchar('file_hash', { length: 64 }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('book_serialization_book_idx').on(t.bookId), index('book_serialization_aliases_idx').using('gin', t.aliases)],
);

export const bookSerializationReads = pgTable(
  'book_serialization_reads',
  {
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    fileId: integer('file_id')
      .notNull()
      .references(() => bookFiles.id, { onDelete: 'cascade' }),
    seenRevision: integer('seen_revision').notNull().default(0),
    seenAt: timestamp('seen_at', { withTimezone: true })
      .notNull()
      .default(sql`now()`),
  },
  (t) => [primaryKey({ columns: [t.userId, t.fileId] }), index('book_serialization_reads_file_idx').on(t.fileId)],
);
