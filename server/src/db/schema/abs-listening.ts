import { boolean, foreignKey, integer, pgTable, primaryKey, timestamp } from 'drizzle-orm/pg-core';

import { users } from './auth';
import { audiobookProgress } from './reader';

export const absListening = pgTable(
  'abs_listening',
  {
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    bookId: integer('book_id').notNull(),
    hidden: boolean('hidden').notNull().default(false),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.bookId] }),
    foreignKey({
      columns: [t.userId, t.bookId],
      foreignColumns: [audiobookProgress.userId, audiobookProgress.bookId],
      name: 'abs_listening_progress_fk',
    }).onDelete('cascade'),
  ],
);
