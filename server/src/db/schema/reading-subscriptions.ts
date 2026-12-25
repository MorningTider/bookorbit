import { sql } from 'drizzle-orm';
import { boolean, check, index, integer, pgTable, primaryKey, serial, timestamp, uniqueIndex, varchar } from 'drizzle-orm/pg-core';
import { users } from './auth';
import { authors } from './metadata';
import { bookSeries } from './series';

export const readingSubscriptions = pgTable(
  'reading_subscriptions',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    authorId: integer('author_id').references(() => authors.id, { onDelete: 'cascade' }),
    seriesId: integer('series_id').references(() => bookSeries.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('reading_subscriptions_target_chk', sql`num_nonnulls(${t.authorId}, ${t.seriesId}) = 1`),
    uniqueIndex('reading_subscriptions_author_uidx').on(t.userId, t.authorId),
    uniqueIndex('reading_subscriptions_series_uidx').on(t.userId, t.seriesId),
    index('reading_subscriptions_user_idx').on(t.userId, t.id),
    index('reading_subscriptions_author_idx').on(t.authorId),
    index('reading_subscriptions_series_idx').on(t.seriesId),
  ],
);

export const readingAlertPreferences = pgTable(
  'reading_alert_preferences',
  {
    userId: integer('user_id')
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),
    updates: boolean('updates').notNull().default(true),
    failures: boolean('failures').notNull().default(true),
    completions: boolean('completions').notNull().default(true),
    newBooks: boolean('new_books').notNull().default(true),
    digest: boolean('digest').notNull().default(false),
    inApp: boolean('in_app').notNull().default(true),
    desktop: boolean('desktop').notNull().default(false),
    digestEmail: boolean('digest_email').notNull().default(false),
    enabledAt: timestamp('enabled_at', { withTimezone: true }).notNull().defaultNow(),
    lastDigestAt: timestamp('last_digest_at', { withTimezone: true }).notNull().defaultNow(),
    nextScanAt: timestamp('next_scan_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('reading_alert_preferences_scan_idx').on(t.nextScanAt, t.userId)],
);

export const readingAlertDeliveries = pgTable(
  'reading_alert_deliveries',
  {
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    eventKey: varchar('event_key', { length: 120 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.eventKey] }), index('reading_alert_deliveries_created_idx').on(t.createdAt)],
);
