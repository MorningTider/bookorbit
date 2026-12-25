import { bigint, boolean, index, integer, pgTable, serial, timestamp, uuid, varchar } from 'drizzle-orm/pg-core';
import type { RecoveryAction } from '@bookorbit/types';
import { users } from './auth';

export const fileRecoveryPreferences = pgTable('file_recovery_preferences', {
  userId: integer('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  enabled: boolean('enabled').notNull().default(false),
});

export const fileRecoveryCopies = pgTable(
  'file_recovery_copies',
  {
    sequence: serial('sequence').primaryKey(),
    id: uuid('id').notNull().unique(),
    userId: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
    action: varchar('action', { length: 16 }).$type<RecoveryAction>().notNull(),
    libraryId: integer('library_id').notNull(),
    folderId: integer('folder_id').notNull(),
    bookId: integer('book_id').notNull(),
    fileId: integer('file_id').notNull(),
    absolutePath: varchar('absolute_path', { length: 4096 }).notNull(),
    root: varchar('root', { length: 4096 }).notNull(),
    size: bigint('size', { mode: 'number' }).notNull(),
    sha256: varchar('sha256', { length: 64 }).notNull(),
    afterSha256: varchar('after_sha256', { length: 64 }),
    savedAt: timestamp('saved_at', { withTimezone: true }).defaultNow().notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    restoredAt: timestamp('restored_at', { withTimezone: true }),
  },
  (t) => [index('file_recovery_user_seq_idx').on(t.userId, t.sequence), index('file_recovery_expiry_idx').on(t.expiresAt)],
);
