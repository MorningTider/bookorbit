import { randomUUID } from 'node:crypto';
import { eq, and, sql } from 'drizzle-orm';
import { expect, test, vi } from 'vitest';
import { Permission, NotificationType } from '@bookorbit/types';
import {
  authors,
  bookAuthors,
  bookFiles,
  bookFollows,
  bookFollowJobs,
  bookMetadata,
  books,
  bookSeries,
  bookSeriesMemberships,
  readingAlertPreferences,
  notifications,
  userLibraryAccess,
} from '../src/db/schema';
import { ReadingAlertsWorker } from '../src/modules/reading-subscriptions/reading-alerts.worker';
import { ReadingSubscriptionsRepository } from '../src/modules/reading-subscriptions/reading-subscriptions.repository';
import { SystemMailService } from '../src/modules/email/system-mail.service';
import {
  authHeader,
  closeReaderStateIsolationE2EContext,
  createLibraryWithFolder,
  createReaderStateIsolationE2EContext,
  createUserAndLogin,
  grantLibraryAccess,
} from './e2e/reader-state-isolation/reader-state-isolation-harness';

test(
  'reading alerts require current access, deduplicate matching authors, series and job retries, and deliver only to their owner',
  { timeout: 90000 },
  async ({ onTestFinished }) => {
    const ctx = await createReaderStateIsolationE2EContext();
    onTestFinished(async () => {
      await closeReaderStateIsolationE2EContext(ctx);
      vi.restoreAllMocks();
    });
    const mail = vi.spyOn(ctx.app.get(SystemMailService), 'sendReadingDigest').mockResolvedValue(undefined);
    vi.spyOn(ctx.app.get(SystemMailService), 'isConfigured').mockResolvedValue(true);
    const library = await createLibraryWithFolder(ctx);
    const owner = await createUserAndLogin(ctx, { permissions: [Permission.NotificationAccess, Permission.EmailSend] });
    const other = await createUserAndLogin(ctx, { permissions: [Permission.NotificationAccess] });
    const denied = await createUserAndLogin(ctx, { permissions: [] });
    const [author] = await ctx.db
      .insert(authors)
      .values({ name: 'Author ' + randomUUID() })
      .returning();
    const [series] = await ctx.db.insert(bookSeries).values({ name: 'Series A', normalizedName: randomUUID() }).returning();
    async function addBook(title: string) {
      const [book] = await ctx.db
        .insert(books)
        .values({ libraryId: library.libraryId, libraryFolderId: library.libraryFolderId, folderPath: library.folderPath + '/' + title })
        .returning();
      await ctx.db.insert(bookMetadata).values({ bookId: book.id, title });
      await ctx.db.insert(bookAuthors).values({ authorId: author.id, bookId: book.id });
      await ctx.db.insert(bookSeriesMemberships).values({ bookId: book.id, seriesId: series.id });
      return book;
    }
    const first = await addBook('One');
    async function call(method: 'GET' | 'PUT' | 'DELETE', path = '', token = owner.accessToken, payload?: Record<string, unknown>) {
      return ctx.app.inject({ method, url: '/api/v1/reading-subscriptions' + path, headers: authHeader(token), payload });
    }
    const authorUrl = '/author/' + author.id;
    expect((await call('GET', '', denied.accessToken)).statusCode).toBe(403);
    expect((await call('PUT', authorUrl)).statusCode).toBe(404);
    await grantLibraryAccess(ctx, owner.userId, library.libraryId);
    await grantLibraryAccess(ctx, other.userId, library.libraryId);
    expect((await call('PUT', authorUrl)).json()).toEqual({ subscribed: true });
    expect((await call('PUT', authorUrl)).json()).toEqual({ subscribed: true });
    expect((await call('PUT', '/series/' + series.id)).json()).toEqual({ subscribed: true });
    expect((await call('GET', authorUrl, other.accessToken)).json()).toEqual({ subscribed: false });
    expect((await call('GET', '', other.accessToken)).json()).toMatchObject({ total: 0, items: [] });
    expect((await call('GET')).json()).toMatchObject({ total: 2, items: [{ name: series.name }, { name: author.name }] });
    const options = {
      updates: true,
      newBooks: true,
      failures: true,
      completions: true,
      inApp: true,
      desktop: false,
      digest: true,
      digestEmail: true,
    };
    expect((await call('PUT', '/alerts', other.accessToken, options)).statusCode).toBe(403);
    expect((await call('PUT', '/alerts', owner.accessToken, { ...options, userId: other.userId })).statusCode).toBe(400);
    expect((await call('PUT', '/alerts', owner.accessToken, options)).statusCode).toBe(200);
    const second = await addBook('Two');
    async function followBook(book: typeof first) {
      const [file] = await ctx.db
        .insert(bookFiles)
        .values({
          bookId: book.id,
          libraryFolderId: library.libraryFolderId,
          absolutePath: book.folderPath + '/book.epub',
          ino: BigInt(book.id),
          format: 'epub',
        })
        .returning();
      const [follow] = await ctx.db
        .insert(bookFollows)
        .values({ userId: owner.userId, bookId: book.id, fileId: file.id, provider: 'fanqie', sourceBookId: '1234567890123456' })
        .returning();
      return { userId: owner.userId, followId: follow.id, bookId: book.id, fileId: file.id, operation: 'automatic', endedAt: new Date() };
    }
    const base = await followBook(first);
    const pending = await followBook(second);
    const check = { ...pending, status: 'completed', result: 'completed', operation: 'check', chapterCountAfter: 5, availableChapters: 0 };
    await ctx.db.insert(bookFollowJobs).values([
      { ...base, status: 'cancelled', result: 'needs-you' },
      { ...base, status: 'failed', result: 'failed' },
      { ...base, status: 'failed', result: 'failed' },
      { ...base, status: 'completed', result: 'completed', previousStatus: 'ongoing', sourceStatus: 'completed', firstAddedHref: 'one.xhtml' },
      { ...pending, status: 'failed', result: 'failed' },
      { ...pending, status: 'failed', result: 'failed' },
      { ...check, availableChapters: 1 },
      { ...check, chapterCountAfter: 0 },
      { ...check, fileId: base.fileId },
      { ...check, userId: other.userId },
      { ...check, status: 'cancelled', result: 'cancelled' },
    ]);
    await ctx.db
      .update(readingAlertPreferences)
      .set({ lastDigestAt: sql`now()-interval '25 hours'` })
      .where(eq(readingAlertPreferences.userId, owner.userId));
    const worker = ctx.app.get(ReadingAlertsWorker);
    async function run() {
      await ctx.db
        .update(readingAlertPreferences)
        .set({ nextScanAt: new Date(0) })
        .where(eq(readingAlertPreferences.userId, owner.userId));
      await worker.tick();
    }
    async function alerts(userId: number) {
      return ctx.db
        .select()
        .from(notifications)
        .where(
          and(
            eq(notifications.userId, userId),
            sql`${notifications.type} in (${NotificationType.ReadingSubscription},${NotificationType.ReadingSubscriptionFailure})`,
          ),
        );
    }
    mail.mockRejectedValueOnce(new Error('Simulated SMTP error'));
    await run();
    expect(await alerts(owner.userId)).toHaveLength(4);
    expect(mail).toHaveBeenCalledTimes(1);
    await run();
    await run();
    const events = await alerts(owner.userId);
    expect(events.map((item) => item.title)).toHaveLength(4);
    expect(events.filter((item) => item.message === 'Two' && item.type === NotificationType.ReadingSubscription)).toHaveLength(1);
    expect(events.filter((item) => item.type === NotificationType.ReadingSubscriptionFailure)).toMatchObject([{ message: 'Two' }]);
    expect(events).toContainEqual(expect.objectContaining({ meta: expect.objectContaining({ kind: 'digest', failures: 2, unresolved: 1 }) }));
    expect(mail).toHaveBeenLastCalledWith(expect.any(String), expect.stringContaining('其中 1 本仍待处理'));
    expect(mail).toHaveBeenCalledTimes(2);
    expect(await alerts(other.userId)).toHaveLength(0);
    const repo = ctx.app.get(ReadingSubscriptionsRepository);
    const digest = () => repo.digest(owner.userId, new Date(0), new Date(), sql`true`);
    const failures = () => repo.followEvents(owner.userId, new Date(0), new Date(), sql`true`, { ...options, updates: false, completions: false });
    await ctx.db.insert(bookFollowJobs).values(check);
    expect(await digest()).toMatchObject({ failures: 2, unresolved: 0 });
    expect(await failures()).toEqual([]);
    await ctx.db.insert(bookFollowJobs).values({ ...base, status: 'needs-you', result: 'needs-you' });
    expect(await digest()).toMatchObject({ failures: 2, unresolved: 1 });
    expect(await failures()).toMatchObject([{ bookId: first.id, failed: true }]);
    await ctx.db.delete(userLibraryAccess).where(eq(userLibraryAccess.userId, owner.userId));
    expect((await call('GET')).json()).toMatchObject({ total: 0, items: [] });
    await addBook('Three');
    await run();
    expect(await alerts(owner.userId)).toHaveLength(4);
    async function claim() {
      await ctx.db
        .update(readingAlertPreferences)
        .set({ nextScanAt: new Date(0) })
        .where(eq(readingAlertPreferences.userId, owner.userId));
      const claim = (await repo.claim()).find((row) => row.userId === owner.userId);
      expect(claim).toBeDefined();
      return claim!;
    }
    const beforeUnsubscribe = await claim();
    expect((await call('DELETE', authorUrl)).json()).toEqual({ subscribed: false });
    expect(await repo.reserve(beforeUnsubscribe, ['book:unsubscribe'])).toEqual(new Set());
    const beforePreferenceChange = await claim();
    expect((await call('PUT', '/alerts', owner.accessToken, { ...options, digestEmail: false })).statusCode).toBe(200);
    expect(await repo.reserve(beforePreferenceChange, ['digest:disabled:email'])).toEqual(new Set());
    const active = await claim();
    const concurrent = await Promise.all([repo.reserve(active, ['book:duplicate']), repo.reserve(active, ['book:duplicate'])]);
    expect(concurrent.reduce((count, reserved) => count + reserved.size, 0)).toBe(1);
  },
);
