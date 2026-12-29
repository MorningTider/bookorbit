import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Test } from '@nestjs/testing';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DB } from '../../db/db.module';
import * as schema from '../../db/schema';
import { BookFollowRepository } from './book-follow.repository';
import { MetadataService } from '../metadata/metadata.service';
import { BookMetadataLockService } from '../book-metadata-lock/book-metadata-lock.service';

const url = process.env.BOOK_FOLLOW_TEST_DATABASE_URL;
describe.skipIf(!url)('book follow PostgreSQL integration', () => {
  let pool: Pool;
  let repository: BookFollowRepository;
  let metadata: MetadataService;
  const locks = { filterAutomatedBookUpdate: vi.fn((_bookId, dto) => Promise.resolve({ dto })) };
  beforeAll(async () => {
    const target = new URL(url!);
    if (!['localhost', '127.0.0.1'].includes(target.hostname) || target.pathname !== '/bookorbit_follow_test')
      throw new Error('Use a dedicated local bookorbit_follow_test database');
    pool = new Pool({ connectionString: url });
    await pool.query('DROP TABLE IF EXISTS book_follow_jobs, book_follows, book_tags, tags, book_files, books, users CASCADE');
    await pool.query(
      'CREATE TABLE users(id integer PRIMARY KEY, username text NOT NULL); CREATE TABLE books(id integer PRIMARY KEY); CREATE TABLE book_files(id integer PRIMARY KEY); CREATE TABLE tags(id serial PRIMARY KEY, name varchar(200) NOT NULL UNIQUE); CREATE TABLE book_tags(book_id integer NOT NULL, tag_id integer NOT NULL, PRIMARY KEY(book_id,tag_id))',
    );
    await pool.query("INSERT INTO books VALUES(10); INSERT INTO tags(name) VALUES('手动标签'); INSERT INTO book_tags SELECT 10,id FROM tags");
    await pool.query(await readFile(join(__dirname, '../../db/migrations/0138_book_follow.sql'), 'utf8'));
    await pool.query(`
      INSERT INTO users VALUES(1,'one'),(2,'two');
      INSERT INTO book_files VALUES(20);
      INSERT INTO book_follows(user_id,book_id,file_id,provider,source_book_id,source_status,auto_enabled,next_check_at,chapters,review_reason) VALUES
        (1,10,20,'fanqie','1234567890123456','ongoing',true,'2026-01-01 12:00:00+00','[{"id":"old"}]',null),
        (2,10,20,'fanqie','1234567890123456','ongoing',false,null,'[{"id":"paused"}]','chapter-changed');
      INSERT INTO book_follow_jobs(follow_id,user_id,book_id,operation,status,error) VALUES(2,2,10,'automatic','needs-you','chapter-changed');
    `);
    const extension = await readFile(join(__dirname, '../../db/migrations/0185_follow_discovery_listening.sql'), 'utf8');
    for (const statement of extension.split('--> statement-breakpoint')) {
      if (/\b(?:TABLE|ON) "book_follow(?:s|_jobs)"/.test(statement)) await pool.query(statement);
    }
    await pool.query(await readFile(join(__dirname, '../../db/migrations/0191_follow_pending_due_index.sql'), 'utf8'));
    expect((await pool.query('SELECT origin FROM book_tags')).rows[0].origin).toBe('manual');
    const migrated = (await pool.query('SELECT * FROM book_follows ORDER BY user_id')).rows;
    expect(migrated).toMatchObject([
      {
        auto_enabled: true,
        interval_hours: 6,
        activate_after_check: false,
        next_check_at: new Date('2026-01-01T12:00:00Z'),
        chapters: [{ id: 'old' }],
      },
      { auto_enabled: false, interval_hours: 6, next_check_at: null, review_reason: 'chapter-changed', chapters: [{ id: 'paused' }] },
    ]);
    expect((await pool.query('SELECT * FROM book_follow_jobs')).rows).toMatchObject([
      { user_id: 2, status: 'needs-you', error: 'chapter-changed', result: null, ended_at: null, first_added_href: null },
    ]);
    const module = await Test.createTestingModule({
      providers: [
        BookFollowRepository,
        MetadataService,
        { provide: DB, useValue: drizzle(pool, { schema }) },
        { provide: BookMetadataLockService, useValue: locks },
      ],
    })
      .useMocker(() => ({}))
      .compile();
    repository = module.get(BookFollowRepository);
    metadata = module.get(MetadataService);
  });
  beforeEach(async () => {
    await pool.query('TRUNCATE book_follow_jobs, book_follows, book_tags, tags, book_files, books, users RESTART IDENTITY CASCADE');
    await pool.query("INSERT INTO users VALUES(1,'one'),(2,'two'); INSERT INTO books VALUES(10),(11); INSERT INTO book_files VALUES(20),(21)");
    locks.filterAutomatedBookUpdate.mockImplementation((_bookId, dto) => Promise.resolve({ dto }));
  });
  afterAll(async () => {
    await pool?.end();
  });
  async function follow(userId = 1, bookId = 10, fileId = 20) {
    return repository.save(userId, bookId, { fileId, sourceBookId: '1234567890123456', autoEnabled: false });
  }
  async function dueFollow() {
    const row = await follow();
    await repository.patch(row.id, 1, { autoEnabled: true, sourceStatus: 'ongoing', nextCheckAt: new Date(0) });
    return (await repository.due())[0]!;
  }
  async function awaitingActivation() {
    return repository.save(1, 10, { fileId: 20, sourceBookId: '1234567890123456', autoEnabled: false, activateAfterCheck: true });
  }
  const activation = {
    autoEnabled: true,
    activateAfterCheck: false,
    sourceStatus: 'ongoing' as const,
    chapters: [{ id: '1', href: '1.xhtml', sha256: 'chapter-hash', title: '第一章' }],
    baselineSha256: 'verified-file',
    availableChapters: 2,
    nextCheckAt: new Date(0),
  };
  it.each(['failed', 'expired'])('retries an opted-in first check once early, then on the normal cycle after %s', async (first) => {
    const row = await awaitingActivation();
    const initial = await repository.enqueue(row, 'check');
    await repository.claim('worker');
    if (first === 'expired') {
      await pool.query("UPDATE book_follow_jobs SET lease_until = now() - interval '1 minute' WHERE id=$1", [initial.id]);
      expect(await repository.claim('recovery')).toBeNull();
    } else {
      await repository.finish(initial.id, 'worker', 'failed', '番茄目录访问失败 (HTTP 445)');
    }
    const failed = await repository.get(1, 10);
    expect(failed).toMatchObject({ autoEnabled: false, activateAfterCheck: true });
    expect(failed!.nextCheckAt!.getTime() - Date.now()).toBeGreaterThan(14 * 60000);
    expect(failed!.nextCheckAt!.getTime() - Date.now()).toBeLessThan(16 * 60000);
    expect(await repository.pageForJobs(failures)).toMatchObject([{ nextFollowCheckAt: failed?.nextCheckAt }]);
    expect(await repository.due()).toEqual([]);
    await repository.patch(row.id, 1, { nextCheckAt: new Date(0) });
    const [due] = await repository.due();
    expect(due).toMatchObject({ id: row.id, autoEnabled: false, activateAfterCheck: true });
    await expect(repository.enqueue(due!, 'automatic')).rejects.toThrow('排期');
    const retry = await repository.enqueue(due!, 'check');
    await repository.claim('worker');
    await repository.finish(retry.id, 'worker', 'failed', 'still offline');
    const second = await repository.get(1, 10);
    expect(second!.nextCheckAt!.getTime() - Date.now()).toBeGreaterThan(5.9 * 3600000);
    expect(second!.nextCheckAt!.getTime() - Date.now()).toBeLessThan(6.1 * 3600000);
    await expect(repository.enqueue(due!, 'check')).rejects.toThrow('排期');
    const manual = await repository.enqueue(row, 'check');
    await repository.claim('worker');
    expect(await repository.finish(manual.id, 'worker', 'completed', null, activation)).toBe('completed');
    expect(await repository.get(1, 10)).toMatchObject(activation);
    expect(await repository.latest(1, 10)).toMatchObject({ sourceStatus: 'ongoing', availableChapters: 2, chapterCountAfter: 1 });
    expect(await repository.due()).toMatchObject([{ id: row.id, autoEnabled: true, activateAfterCheck: false }]);
  });
  it('recovers legacy unscheduled checks after a normal interval but never revives an accepted cancellation', async () => {
    const row = await awaitingActivation();
    const job = await repository.enqueue(row, 'check');
    await repository.claim('worker');
    await repository.finish(job.id, 'worker', 'failed');
    await pool.query("UPDATE book_follows SET next_check_at=null, updated_at=now()-interval '1 day'");
    expect(await repository.due()).toEqual([]);
    await pool.query("UPDATE book_follow_jobs SET ended_at=now()-interval '1 day', updated_at=now()-interval '1 day'");
    expect(await repository.due()).toMatchObject([{ id: row.id, autoEnabled: false, activateAfterCheck: true }]);
    await pool.query('UPDATE book_follow_jobs SET cancel_requested=true');
    expect(await repository.due()).toEqual([]);
    expect((await repository.target(row.id, 1)).activateAfterCheck).toBe(false);
  });
  it('does not lose an initial opt-in when the import is interrupted before enqueue', async () => {
    const row = await awaitingActivation();
    expect(row.nextCheckAt).toBeInstanceOf(Date);
    await repository.patch(row.id, 1, { nextCheckAt: new Date(0) });
    const [due] = await repository.due();
    await repository.rescheduleDue(due!, 'defer');
    expect((await repository.get(1, 10))!.nextCheckAt!.getTime() - Date.now()).toBeGreaterThan(5.9 * 3600000);
    await expect(repository.enqueue(due!, 'check')).rejects.toThrow('排期');
  });
  it('isolates pending checks from another reader cancelling a check on the same book', async () => {
    const first = await follow(2);
    const cancelled = await repository.enqueue(first, 'check');
    await repository.cancel(cancelled.id, 2);
    const row = await awaitingActivation();
    await repository.patch(row.id, 1, { nextCheckAt: new Date(0) });
    expect(await repository.get(1, 10)).toMatchObject({ activateAfterCheck: true });
    const [due] = await repository.due();
    expect(due).toMatchObject({ userId: 1, activateAfterCheck: true });
    const job = await repository.enqueue(due!, 'check');
    await repository.claim('worker');
    expect(await repository.cancel(job.id, 2)).toBeUndefined();
    expect(await repository.finish(job.id, 'worker', 'completed', null, activation)).toBe('completed');
    expect(await repository.get(1, 10)).toMatchObject(activation);
    expect(await repository.get(2, 10)).toMatchObject({ autoEnabled: false, nextCheckAt: null });
  });
  it.each(['disabled', 'review', 'changed'] as const)('stops pending checks for %s subscriptions', async (stop) => {
    const row = await awaitingActivation();
    await repository.patch(row.id, 1, { nextCheckAt: new Date(0) });
    const [due] = await repository.due();
    if (stop === 'disabled') await repository.rescheduleDue(due!, 'disable');
    if (stop === 'review') {
      const job = await repository.enqueue(due!, 'check');
      await repository.claim('worker');
      await repository.finish(job.id, 'worker', 'needs-you', 'chapter-changed');
    }
    if (stop === 'changed') await repository.save(1, 10, { fileId: 21, sourceBookId: row.sourceBookId });
    await expect(repository.enqueue(due!, 'check')).rejects.toThrow('排期');
    expect(await repository.get(1, 10)).toMatchObject({ autoEnabled: false, activateAfterCheck: false, nextCheckAt: null });
    expect(await repository.due()).toEqual([]);
  });
  it('preserves pending checks across partial settings saves but invalidates an old reservation on explicit opt-out', async () => {
    const row = await awaitingActivation();
    await repository.patch(row.id, 1, { nextCheckAt: new Date(0) });
    const settings = { fileId: row.fileId, sourceBookId: row.sourceBookId };
    expect(await repository.save(1, 10, settings)).toMatchObject({ activateAfterCheck: true, nextCheckAt: new Date(0) });
    const [due] = await repository.due();
    expect(await repository.save(1, 10, { ...settings, autoEnabled: false })).toMatchObject({ activateAfterCheck: false, nextCheckAt: null });
    await expect(repository.enqueue(due!, 'check')).rejects.toThrow('排期');
    await repository.rescheduleDue(due!, 'busy');
    expect(await repository.due()).toEqual([]);
  });
  it.each(['queued', 'deferred', 'failed', 'needs-you', 'completed', 'expired'] as const)(
    'cancels an opt-in and blocks later activation or retries (%s)',
    async (outcome) => {
      const row = await awaitingActivation();
      const job = await repository.enqueue(row, 'check');
      if (outcome !== 'queued') await repository.claim('worker');
      if (outcome === 'deferred') await repository.defer(job.id, 'worker');
      await repository.cancel(job.id, 1);
      if (outcome === 'expired') {
        await pool.query("UPDATE book_follow_jobs SET lease_until = now() - interval '1 minute' WHERE id=$1", [job.id]);
      } else if (outcome !== 'queued' && outcome !== 'deferred') {
        expect(await repository.finish(job.id, 'worker', outcome, 'late error', outcome === 'completed' ? activation : undefined)).toBe('cancelled');
      }
      expect(await repository.claim('restarted')).toBeNull();
      expect(await repository.latest(1, 10)).toMatchObject({ status: 'cancelled', result: 'cancelled', error: null });
      expect(await repository.get(1, 10)).toMatchObject({
        autoEnabled: false,
        activateAfterCheck: false,
        nextCheckAt: null,
        sourceStatus: 'unknown',
        chapters: [],
        baselineSha256: null,
        reviewReason: null,
      });
    },
  );
  it('preserves the normal deadline when a cancelled automatic check reports a source error', async () => {
    const row = await dueFollow();
    const job = await repository.enqueue(row, 'automatic');
    await repository.claim('worker');
    const deadline = (await repository.get(1, 10))?.nextCheckAt;
    await repository.cancel(job.id, 1);
    await repository.finish(job.id, 'worker', 'failed', 'source unavailable');
    expect(await repository.latest(1, 10)).toMatchObject({ status: 'cancelled', error: null });
    expect(await repository.get(1, 10)).toMatchObject({ autoEnabled: true, nextCheckAt: deadline });
  });
  it('resumes the same deferred check after restart and never requeues a file commit', async () => {
    const row = await awaitingActivation();
    const job = await repository.enqueue(row, 'check');
    await repository.claim('worker');
    await repository.defer(job.id, 'worker');
    expect(await repository.claim('restarted')).toMatchObject({ id: job.id, operation: 'check', status: 'running' });
    expect(await repository.get(1, 10)).toMatchObject({ autoEnabled: false, activateAfterCheck: true });
    await repository.beginCommit(job.id, 'restarted');
    await repository.defer(job.id, 'restarted');
    expect(await repository.latest(1, 10)).toMatchObject({ status: 'running', phase: 'committing' });
  });
  it('keeps the original automatic deadline through settings saves and manual checks', async () => {
    const due = await dueFollow();
    const job = await repository.enqueue(due, 'automatic');
    await repository.claim('worker');
    await repository.finish(job.id, 'worker', 'completed');
    const before = (await repository.get(1, 10))!;
    const saved = await repository.save(1, 10, { fileId: 20, sourceBookId: before.sourceBookId, autoEnabled: true });
    expect(saved.nextCheckAt).toEqual(before.nextCheckAt);
    const manual = await repository.enqueue(saved, 'check');
    await repository.claim('worker');
    await repository.finish(manual.id, 'worker', 'completed');
    expect((await repository.get(1, 10))?.nextCheckAt).toEqual(before.nextCheckAt);
    await expect(repository.enqueue(due, 'automatic')).rejects.toThrow('排期');
  });
  it('rejects an outdated schedule after the user disables or edits the subscription', async () => {
    const due = await dueFollow();
    const settings = { fileId: 20, sourceBookId: '1234567890123456' };
    await repository.save(1, 10, { ...settings, autoEnabled: false });
    await expect(repository.enqueue(due, 'automatic')).rejects.toThrow('排期');
    await repository.rescheduleDue(due, 'busy');
    expect(await repository.get(1, 10)).toMatchObject({ autoEnabled: false, nextCheckAt: null });
    await repository.save(1, 10, { ...settings, autoEnabled: true, statusOverride: 'ongoing' });
    await repository.rescheduleDue(due, 'disable');
    expect(await repository.due()).toHaveLength(1);
    expect(await repository.latest(1, 10)).toBeNull();
  });
  it('does not let busy books starve the rest of the due page and defers overload for five minutes', async () => {
    const due = await dueFollow();
    const manual = await repository.enqueue(due, 'check');
    expect(await repository.due()).toEqual([]);
    await repository.cancel(manual.id, 1);
    await repository.rescheduleDue(due, 'busy');
    const row = await repository.get(1, 10);
    expect(row!.nextCheckAt!.getTime() - Date.now()).toBeGreaterThan(4 * 60000);
    expect(row!.nextCheckAt!.getTime() - Date.now()).toBeLessThan(6 * 60000);
  });
  it('retries the first automatic failure early but does not loop on persistent outages', async () => {
    const due = await dueFollow();
    const first = await repository.enqueue(due, 'automatic');
    await repository.claim('worker');
    await repository.finish(first.id, 'worker', 'failed', 'source unavailable');
    const row = await repository.get(1, 10);
    expect(row?.autoEnabled).toBe(true);
    expect(row!.nextCheckAt!.getTime() - Date.now()).toBeGreaterThan(14 * 60000);
    expect(row!.nextCheckAt!.getTime() - Date.now()).toBeLessThan(16 * 60000);
    await repository.patch(due.id, 1, { nextCheckAt: new Date(0) });
    const second = await repository.enqueue((await repository.due())[0]!, 'automatic');
    await repository.claim('worker');
    await repository.finish(second.id, 'worker', 'failed', 'source unavailable');
    expect((await repository.get(1, 10))!.nextCheckAt!.getTime() - Date.now()).toBeGreaterThan(5.9 * 3600000);
  });
  it.each([
    ['expired', 'expired'],
    ['expired', 'failed'],
    ['failed', 'expired'],
  ])('schedules only one early retry across automatic interruptions: %s then %s', async (first, second) => {
    const follow = await dueFollow();
    for (const [index, outcome] of [first, second].entries()) {
      await repository.patch(follow.id, 1, { nextCheckAt: new Date(0) });
      const job = await repository.enqueue((await repository.due())[0]!, 'automatic');
      await repository.claim('worker');
      if (outcome === 'expired') {
        await pool.query("UPDATE book_follow_jobs SET lease_until = now() - interval '1 minute' WHERE id=$1", [job.id]);
        expect(await repository.claim('recovery')).toBeNull();
      } else {
        await repository.finish(job.id, 'worker', 'failed', 'source unavailable');
      }
      const delay = (await repository.get(1, 10))!.nextCheckAt!.getTime() - Date.now();
      const minutes = index === 0 ? 15 : 360;
      expect(delay).toBeGreaterThan((minutes - 1) * 60000);
      expect(delay).toBeLessThan((minutes + 1) * 60000);
    }
  });
  it('rejects stale writes and recovers an interrupted download without touching an active subscription', async () => {
    const due = await dueFollow();
    const job = await repository.enqueue(due, 'automatic');
    await repository.claim('worker');
    const lease = { id: job.id, workerId: 'worker' };
    await repository.patch(due.id, 1, { availableChapters: 3 }, lease);
    await repository.progress(job.id, 'worker', { phase: 'downloading' });
    await pool.query("UPDATE book_follow_jobs SET lease_until = now() - interval '1 minute' WHERE id = $1", [job.id]);
    expect(await repository.heartbeat(job.id, 'worker')).toBeUndefined();
    expect(await repository.beginCommit(job.id, 'worker')).toBeUndefined();
    await repository.finish(job.id, 'worker', 'completed');
    await repository.defer(job.id, 'worker');
    expect((await repository.latest(1, 10))?.status).toBe('running');
    await expect(repository.patch(due.id, 1, { availableChapters: 0 }, lease)).rejects.toMatchObject({ name: 'AbortError' });
    expect(await repository.claim('other')).toBeNull();
    expect((await repository.latest(1, 10))?.status).toBe('failed');
    expect(await repository.get(1, 10)).toMatchObject({ autoEnabled: true, reviewReason: null, availableChapters: 3 });
    expect((await repository.get(1, 10))!.nextCheckAt!.getTime() - Date.now()).toBeLessThan(16 * 60000);
  });
  it('keeps the baseline on access or temporary directory errors even for an older client', async () => {
    const due = await dueFollow();
    const chapters = [{ id: '101', title: '第一章', href: '1.xhtml', sha256: 'abc' }];
    const reason = '新增目录包含受限章节，未更新原文件';
    await repository.patch(due.id, 1, { chapters, availableChapters: 1, baselineSha256: 'hash', sourceStatus: 'completed', reviewReason: reason });
    const saved = await repository.save(1, 10, { fileId: 20, sourceBookId: '1234567890123456', autoEnabled: false }, true);
    expect(saved).toMatchObject({ chapters, availableChapters: 1, baselineSha256: 'hash', sourceStatus: 'completed', reviewReason: reason });
    await repository.patch(due.id, 1, { reviewReason: '本地文件发生变化，请重新核对目录映射' });
    const reset = await repository.save(1, 10, { fileId: 20, sourceBookId: '1234567890123456', autoEnabled: false }, true);
    expect(reset).toMatchObject({ chapters: [], baselineSha256: null, reviewReason: 'missing-baseline' });
  });
  it('protects legacy mapped files from source changes while permitting rechecks and new targets', async () => {
    const row = await follow();
    const original = { fileId: 20, sourceBookId: row.sourceBookId };
    const alternate = { ...original, sourceBookId: '1234567890123457' };
    expect(await repository.save(1, 10, alternate)).toMatchObject({ ...alternate, chapters: [] });
    await repository.patch(row.id, 1, { chapters: activation.chapters, baselineSha256: 'old', reviewReason: '本地文件发生变化，请重新核对目录映射' });
    for (const reset of [false, true]) await expect(repository.save(1, 10, original, reset)).rejects.toThrow('不同的原始来源');
    expect(await repository.get(1, 10)).toMatchObject({ ...alternate, chapters: activation.chapters, baselineSha256: 'old' });
    expect(await repository.save(1, 10, alternate, true)).toMatchObject({ ...alternate, chapters: [], reviewReason: 'missing-baseline' });
    await repository.patch(row.id, 1, { chapters: activation.chapters, baselineSha256: 'rechecked', reviewReason: null });
    expect(await repository.save(1, 10, { ...original, fileId: 21 })).toMatchObject({
      fileId: 21,
      sourceBookId: original.sourceBookId,
      chapters: [],
    });
  });

  it('deduplicates concurrent enqueue, enforces ownership and prevents simultaneous workers', async () => {
    const row = await follow();
    const [a, b] = await Promise.all([repository.enqueue(row, 'check'), repository.enqueue(row, 'check')]);
    expect(a.id).toBe(b.id);
    expect(await repository.get(2, 10)).toBeNull();
    await expect(repository.target(row.id, 2)).rejects.toThrow();
    expect(await repository.cancel(a.id, 2)).toBeUndefined();
    const results = await Promise.all([repository.claim('worker-a'), repository.claim('worker-b')]);
    expect(results.filter(Boolean)).toHaveLength(1);
    await expect(repository.save(1, 10, { fileId: 20, sourceBookId: '1234567890123456' })).rejects.toThrow('正在执行');
  });
  it('requires review for an interrupted file commit and refuses stale worker completion', async () => {
    const row = await follow();
    await repository.patch(row.id, 1, { autoEnabled: true });
    const job = await repository.enqueue(row, 'update');
    await repository.claim('worker-old');
    await repository.beginCommit(job.id, 'worker-old');
    await pool.query("UPDATE book_follow_jobs SET lease_until = now() - interval '1 minute' WHERE id = $1", [job.id]);
    expect(await repository.claim('worker-new')).toBeNull();
    await repository.finish(job.id, 'worker-old', 'completed');
    expect((await repository.latest(1, 10))?.status).toBe('needs-you');
    expect(await repository.get(1, 10)).toMatchObject({ autoEnabled: false, nextCheckAt: null, reviewReason: expect.stringContaining('任务中断') });
  });
  it.each(['上次任务中断，请检查文件后重新发起', '写入结果未确认，请核对原书与备份'])(
    'requires a successful check before re-enabling a disputed commit (%s)',
    async (reviewReason) => {
      const row = await follow();
      await repository.patch(row.id, 1, { sourceStatus: 'ongoing', reviewReason });
      const settings = { fileId: row.fileId, sourceBookId: row.sourceBookId };
      await expect(repository.save(1, 10, { ...settings, autoEnabled: true })).rejects.toThrow('核对');
      expect(await repository.save(1, 10, { ...settings, autoEnabled: false }, true)).toMatchObject({ reviewReason, autoEnabled: false });
      const changed = { ...settings, sourceBookId: '1234567890123457' };
      expect(await repository.save(1, 10, { ...changed, autoEnabled: false })).toMatchObject({ reviewReason, autoEnabled: false });
      await expect(repository.save(1, 10, { ...changed, autoEnabled: true })).rejects.toThrow('核对');
      const job = await repository.enqueue(row, 'check');
      await repository.claim('worker');
      await repository.finish(job.id, 'worker', 'completed', null, { sourceStatus: 'ongoing', chapters: activation.chapters, reviewReason: null });
      expect(await repository.save(1, 10, { ...changed, autoEnabled: true })).toMatchObject({ reviewReason: null, autoEnabled: true });
    },
  );
  it('makes cancellation and the file commit gate mutually exclusive', async () => {
    const row = await follow();
    const job = await repository.enqueue(row, 'update');
    await repository.claim('worker');
    await repository.cancel(job.id, 1);
    expect(await repository.beginCommit(job.id, 'worker')).toBeUndefined();
    await repository.finish(job.id, 'worker', 'cancelled');
    const next = await repository.enqueue(row, 'update');
    await repository.claim('worker');
    expect(await repository.beginCommit(next.id, 'worker')).toBeDefined();
    expect(await repository.cancel(next.id, 1)).toBeUndefined();
  });
  it('does not revive cancellation when a busy downloader releases the task', async () => {
    const row = await follow();
    const job = await repository.enqueue(row, 'update');
    await repository.claim('worker');
    await repository.cancel(job.id, 1);
    await repository.defer(job.id, 'worker');
    expect((await repository.latest(1, 10))?.status).toBe('cancelled');
    expect(await repository.claim('other-worker')).toBeNull();
  });
  const failures = { view: 'failed' as const, owner: { id: 1, ownerless: false }, cutoffAt: new Date(0), after: null, typeIndex: 11, limit: 10 };
  const history = { ...failures, view: 'history' as const };
  it('archives recovered automatic failures without changing their outcome, error or timestamps', async () => {
    const row = await dueFollow();
    const failed = await repository.enqueue(row, 'automatic');
    await repository.claim('worker');
    await repository.finish(failed.id, 'worker', 'failed', 'source unavailable');
    const original = await repository.latest(1, 10);
    expect(original).toMatchObject({ result: 'failed', status: 'failed', error: 'source unavailable' });
    const schedule = (await repository.get(1, 10))!.nextCheckAt;
    expect(schedule).toBeInstanceOf(Date);
    expect(await repository.pageForJobs(failures)).toMatchObject([{ followRecovered: false, nextFollowCheckAt: schedule }]);
    const cancelled = await repository.enqueue(row, 'update');
    await repository.cancel(cancelled.id, 1);
    await repository.patch(row.id, 1, { nextCheckAt: new Date(0) });
    const retry = await repository.enqueue((await repository.due())[0]!, 'automatic');
    expect(await repository.countForJobs(failures)).toMatchObject({ queue: 1, failed: 1 });
    await repository.claim('worker');
    expect((await repository.pageForJobs(failures)).map((r) => r.job.id)).toEqual([failed.id]);
    await repository.finish(retry.id, 'worker', 'completed');
    expect(await repository.pageForJobs(failures)).toEqual([]);
    expect(await repository.countForJobs(failures)).toMatchObject({ queue: 0, failed: 0 });
    const recovered = (await repository.pageForJobs(history)).find((r) => r.job.id === failed.id);
    expect(recovered).toMatchObject({ followRecovered: true, nextFollowCheckAt: null });
    expect(recovered?.job).toEqual(original);
    const later = await repository.enqueue(row, 'update');
    await repository.claim('worker');
    await repository.finish(later.id, 'worker', 'failed', 'failed again');
    expect((await repository.pageForJobs(failures)).map((r) => r.job.id)).toEqual([later.id]);
    expect((await repository.countForJobs(failures)).failed).toBe(1);
  });
  it('only resolves an update failure by checking a mapped book with no missing chapters', async () => {
    const row = await follow();
    const update = await repository.enqueue(row, 'update');
    await repository.claim('worker');
    await repository.finish(update.id, 'worker', 'failed', 'download failed');
    const check = await repository.enqueue(row, 'check');
    await repository.claim('worker');
    await repository.finish(check.id, 'worker', 'failed', 'catalog failed');
    const mapped = [{ id: '101', title: '第一章', href: '1.xhtml', sha256: 'abc' }];
    for (const { chapters, availableChapters, resolved } of [
      { chapters: [], availableChapters: 0, resolved: false },
      { chapters: mapped, availableChapters: 2, resolved: false },
      { chapters: mapped, availableChapters: 0, resolved: true },
    ]) {
      const retry = await repository.enqueue(row, 'check');
      await repository.claim('worker');
      await repository.patch(row.id, 1, { chapters, availableChapters });
      await repository.finish(retry.id, 'worker', 'completed');
      const visible = resolved ? [] : [update.id];
      expect((await repository.pageForJobs(failures)).map((r) => r.job.id)).toEqual(visible);
      expect((await repository.countForJobs(failures)).failed).toBe(visible.length);
      const archived = (await repository.pageForJobs(history)).map((r) => r.job.id);
      expect(archived).toContain(check.id);
      expect(archived.includes(update.id)).toBe(resolved);
    }
  });
  it('keeps failures scoped to the subscription and target file until the exact history cutoff', async () => {
    const one = await follow();
    const failed = await repository.enqueue(one, 'update');
    await repository.claim('worker');
    await repository.finish(failed.id, 'worker', 'failed', 'source unavailable');
    for (const row of [await follow(2, 10, 20), await follow(1, 11, 20), await follow(1, 10, 21)]) {
      const other = await repository.enqueue(row, 'update');
      await repository.claim('worker');
      await repository.finish(other.id, 'worker', 'completed');
    }
    expect((await repository.pageForJobs(failures)).map((r) => r.job.id)).toEqual([failed.id]);
    expect((await repository.countForJobs({ ...failures, owner: null })).failed).toBe(1);
    expect((await repository.countForJobs({ ...failures, owner: { id: 2, ownerless: false } })).failed).toBe(0);
    const cutoffAt = (await repository.pageForJobs(failures))[0]!.job.updatedAt;
    expect(await repository.pageForJobs({ ...failures, cutoffAt })).toEqual([]);
    expect((await repository.countForJobs({ ...failures, cutoffAt })).failed).toBe(0);
    const aged = (await repository.pageForJobs({ ...history, cutoffAt })).find((r) => r.job.id === failed.id);
    expect(aged).toMatchObject({ followRecovered: false, nextFollowCheckAt: null });
  });
  it('paginates task history with exact microsecond keys and user-filtered counts', async () => {
    const one = await follow();
    const two = await follow(2, 11, 21);
    for (let i = 0; i < 3; i++) {
      const job = await repository.enqueue(one, 'check');
      await repository.claim('worker');
      await repository.finish(job.id, 'worker', 'completed');
    }
    await repository.enqueue(two, 'check');
    const query = { view: 'history' as const, owner: { id: 1, ownerless: false }, cutoffAt: new Date(0), after: null, typeIndex: 11, limit: 2 };
    const first = await repository.pageForJobs(query);
    const second = await repository.pageForJobs({ ...query, after: { ...first[1]!.key, typeIndex: 11 } });
    expect(first).toHaveLength(2);
    expect(second).toHaveLength(1);
    expect(new Set([...first, ...second].map((row) => row.job.id)).size).toBe(3);
    expect((await repository.countForJobs(query)).queue).toBe(0);
    expect((await repository.countForJobs({ ...query, owner: { id: 2, ownerless: false } })).queue).toBe(1);
  });
  it('lists and paginates the queue with running tasks first and ownership enforced', async () => {
    const one = await follow();
    const two = await follow(1, 11, 21);
    const running = await repository.enqueue(one, 'check');
    await repository.claim('worker');
    const queued = await repository.enqueue(two, 'check');
    const query = { view: 'queue' as const, owner: { id: 1, ownerless: false }, cutoffAt: new Date(0), after: null, typeIndex: 11, limit: 1 };
    const first = await repository.pageForJobs(query);
    expect(first.map((row) => row.job.id)).toEqual([running.id]);
    const second = await repository.pageForJobs({ ...query, after: { ...first[0]!.key, typeIndex: 11 } });
    expect(second.map((row) => row.job.id)).toEqual([queued.id]);
    expect(await repository.pageForJobs({ ...query, owner: { id: 2, ownerless: false } })).toEqual([]);
  });
  it('archives earlier review tasks only after a successful recheck of the same subscription', async () => {
    const row = await follow();
    const old = await repository.enqueue(row, 'check');
    await repository.claim('worker');
    await repository.finish(old.id, 'worker', 'needs-you', '目录包含受限章节，未更新原文件');
    const next = await repository.enqueue(row, 'check');
    await repository.claim('worker');
    await repository.finish(next.id, 'wrong-worker', 'completed');
    expect((await pool.query('SELECT status FROM book_follow_jobs WHERE id=$1', [old.id])).rows[0].status).toBe('needs-you');
    await repository.finish(next.id, 'worker', 'completed');
    const archived = (await pool.query('SELECT status,error FROM book_follow_jobs WHERE id=$1', [old.id])).rows[0];
    expect(archived.status).toBe('cancelled');
    expect(archived.error).toContain('受限章节');
  });
  it('only pauses the owning subscription on a committed conflict and retains the mapping when an older client rechecks', async () => {
    const row = await follow();
    const chapters = [{ id: '1', title: '第一章', href: '1.xhtml', sha256: 'abc' }];
    await repository.patch(row.id, 1, { autoEnabled: true, sourceStatus: 'ongoing', nextCheckAt: new Date(0), chapters, baselineSha256: 'abc' });
    const job = await repository.enqueue((await repository.due())[0]!, 'automatic');
    await repository.claim('worker');
    await repository.finish(job.id, 'stale', 'needs-you', 'chapter-changed');
    expect((await repository.get(1, 10))?.autoEnabled).toBe(true);
    await repository.finish(job.id, 'worker', 'needs-you', 'chapter-changed');
    expect(await repository.get(1, 10)).toMatchObject({ autoEnabled: false, nextCheckAt: null, reviewReason: 'chapter-changed' });
    const saved = await repository.save(1, 10, { fileId: 20, sourceBookId: row.sourceBookId, autoEnabled: false }, true);
    expect(saved).toMatchObject({ chapters, baselineSha256: 'abc' });
    await repository.enqueue(row, 'check');
    expect((await repository.get(1, 10))?.nextCheckAt).toBeNull();
  });
  it('resumes a legacy word-count review on opt-in, preserves the baseline and archives it only after success', async () => {
    const row = await follow();
    const chapters = [{ id: '101', title: '第一章', href: '1.xhtml', sha256: 'abc' }];
    await repository.patch(row.id, 1, { autoEnabled: true, sourceStatus: 'ongoing', nextCheckAt: new Date(0), chapters, baselineSha256: 'abc' });
    const old = await repository.enqueue((await repository.due())[0]!, 'automatic');
    await repository.claim('worker');
    const reason = '新增章节正文与来源字数不符，可能为预览或不完整内容，未更新原文件';
    await repository.finish(old.id, 'worker', 'needs-you', reason);
    expect(await repository.due()).toEqual([]);
    const saved = await repository.save(1, 10, { fileId: 20, sourceBookId: row.sourceBookId, autoEnabled: true }, true);
    expect(saved).toMatchObject({ chapters, baselineSha256: 'abc', reviewReason: reason });
    expect(await repository.due()).toMatchObject([{ id: row.id }]);
    const next = await repository.enqueue((await repository.due())[0]!, 'automatic');
    expect((await repository.get(1, 10))!.nextCheckAt!.getTime() - Date.now()).toBeGreaterThan(5.9 * 3600000);
    expect(await repository.due()).toEqual([]);
    expect((await pool.query('SELECT status FROM book_follow_jobs WHERE id=$1', [old.id])).rows[0].status).toBe('needs-you');
    await repository.claim('worker');
    await repository.patch(row.id, 1, { reviewReason: null });
    await repository.finish(next.id, 'worker', 'completed');
    expect((await pool.query('SELECT status FROM book_follow_jobs WHERE id=$1', [old.id])).rows[0].status).toBe('cancelled');
    expect(await repository.get(1, 10)).toMatchObject({ chapters, autoEnabled: true, reviewReason: null });
  });
  it('keeps only the latest review task for each user subscription', async () => {
    const row = await follow();
    const first = await repository.enqueue(row, 'check');
    await repository.claim('worker');
    await repository.finish(first.id, 'worker', 'needs-you', 'restriction');
    const second = await repository.enqueue(row, 'check');
    await repository.claim('worker');
    await repository.finish(second.id, 'worker', 'needs-you', 'restriction');
    const rows = (await pool.query('SELECT id,status FROM book_follow_jobs ORDER BY id')).rows;
    expect(rows).toEqual([
      { id: first.id, status: 'cancelled' },
      { id: second.id, status: 'needs-you' },
    ]);
  });
  it('adds an idempotent system tag and retracts only its own association', async () => {
    await metadata.synchronizeCompletedTag(10, true);
    await metadata.synchronizeCompletedTag(10, true);
    expect((await pool.query('SELECT * FROM book_tags WHERE book_id=10')).rows).toHaveLength(1);
    expect((await pool.query('SELECT origin FROM book_tags WHERE book_id=10')).rows[0].origin).toBe('serialization');
    await metadata.synchronizeCompletedTag(10, false);
    expect((await pool.query('SELECT * FROM book_tags WHERE book_id=10')).rows).toHaveLength(0);
    await pool.query("INSERT INTO book_tags(book_id,tag_id) SELECT 10,id FROM tags WHERE name='已完结'");
    await metadata.synchronizeCompletedTag(10, true);
    await metadata.synchronizeCompletedTag(10, false);
    expect((await pool.query('SELECT origin FROM book_tags WHERE book_id=10')).rows[0].origin).toBe('manual');
  });
  it('preserves completion tags promoted to manual ownership and honors metadata locks', async () => {
    await metadata.synchronizeCompletedTag(10, true);
    await metadata.replaceTags(10, ['已完结', '探案']);
    await metadata.synchronizeCompletedTag(10, false);
    expect((await pool.query('SELECT origin FROM book_tags WHERE book_id=10')).rows.every((row) => row.origin === 'manual')).toBe(true);
    locks.filterAutomatedBookUpdate.mockResolvedValue({ dto: {} });
    await metadata.synchronizeCompletedTag(11, true);
    expect((await pool.query('SELECT * FROM book_tags WHERE book_id=11')).rows).toHaveLength(0);
  });
  it('serializes explicit manual tags with concurrent completion detection', async () => {
    await Promise.all([metadata.synchronizeCompletedTag(10, true), metadata.replaceTags(10, ['已完结'])]);
    await metadata.synchronizeCompletedTag(10, false);
    expect((await pool.query('SELECT origin FROM book_tags WHERE book_id=10')).rows[0].origin).toBe('manual');
  });
  it('transitions mutually exclusive system tags without taking manual ownership', async () => {
    await metadata.synchronizeSerializationTags(10, 'ongoing');
    await metadata.synchronizeSerializationTags(10, 'ongoing');
    await metadata.synchronizeSerializationTags(10, 'unknown');
    const names = async () =>
      (await pool.query('SELECT t.name FROM book_tags bt JOIN tags t ON t.id=bt.tag_id WHERE bt.book_id=10 ORDER BY t.name')).rows.map((r) => r.name);
    expect(await names()).toEqual(['连载中']);
    await metadata.synchronizeSerializationTags(10, 'completed');
    expect(await names()).toEqual(['已完结']);
    await metadata.replaceTags(10, ['已完结']);
    await metadata.synchronizeSerializationTags(10, 'ongoing');
    expect(await names()).toEqual(['已完结', '连载中']);
    locks.filterAutomatedBookUpdate.mockResolvedValue({ dto: {} });
    await metadata.synchronizeSerializationTags(11, 'ongoing');
    expect((await pool.query('SELECT * FROM book_tags WHERE book_id=11')).rows).toHaveLength(0);
  });
});
