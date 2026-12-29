import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Test } from '@nestjs/testing';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { readFile } from 'node:fs/promises';
import type { FollowCatalog } from '@bookorbit/types';
import { DB } from '../../db/db.module';
import * as schema from '../../db/schema';
import { BookService } from '../book/book.service';
import { BookSerializationService } from './book-serialization.service';
import type { RequestUser } from '../../common/types/request-user';

const url = process.env.BOOK_FOLLOW_TEST_DATABASE_URL;
const hash = (value: string) => value.repeat(64);
const snapshot = [{ id: '101', title: '第一章', href: 'chapter.xhtml', sha256: hash('d') }];
const catalog: FollowCatalog = {
  provider: 'fanqie',
  sourceBookId: '1234567890123456',
  title: '当前书名',
  status: 'ongoing',
  statusEvidence: '连载中',
  restrictedChapters: 0,
  chapters: [],
};
const user = { id: 1 } as RequestUser;
describe.skipIf(!url)('serialization PostgreSQL state and read acknowledgement', () => {
  let pool: Pool;
  let admin: Pool;
  let service: BookSerializationService;
  const books = { resolveSelectionToIds: vi.fn(), verifyFileAccess: vi.fn() };
  beforeAll(async () => {
    admin = new Pool({ connectionString: url });
    await admin.query('DROP SCHEMA IF EXISTS serialization_test CASCADE; CREATE SCHEMA serialization_test');
    pool = new Pool({ connectionString: url, options: '-c search_path=serialization_test' });
    await pool.query(
      'CREATE TABLE users(id integer PRIMARY KEY); CREATE TABLE books(id integer PRIMARY KEY); CREATE TABLE book_files(id integer PRIMARY KEY); CREATE TABLE book_follows(user_id integer, file_id integer, status_override varchar(20), chapters jsonb, source_book_id text, baseline_sha256 text)',
    );
    for (const file of ['0139_source-serialization.sql', '0140_source-serialization-indexes.sql', '0190_follow_verified_chapters.sql'])
      await pool.query(
        (await readFile(new URL(`../../db/migrations/${file}`, import.meta.url), 'utf8')).replaceAll('"public".', '"serialization_test".'),
      );
    const module = await Test.createTestingModule({
      providers: [BookSerializationService, { provide: DB, useValue: drizzle(pool, { schema }) }, { provide: BookService, useValue: books }],
    }).compile();
    service = module.get(BookSerializationService);
  });
  beforeEach(async () => {
    await pool.query(
      'TRUNCATE book_serialization_reads, book_serialization, book_follows, book_files, books, users CASCADE; INSERT INTO users VALUES(1),(2); INSERT INTO books VALUES(10); INSERT INTO book_files VALUES(20)',
    );
    books.resolveSelectionToIds.mockReset().mockResolvedValue([10]);
    books.verifyFileAccess.mockReset().mockResolvedValue({ bookId: 10 });
    await service.observe(10, 20, catalog, hash('a'), snapshot);
  });
  afterAll(async () => {
    await pool?.end();
    await admin?.query('DROP SCHEMA IF EXISTS serialization_test CASCADE');
    await admin?.end();
  });
  it('only reuses verified chapter IDs for the exact file, book and source', async () => {
    const next = [...snapshot, { ...snapshot[0]!, id: '102', title: '第二章' }];
    await service.applied(10, 20, hash('b'), next);
    expect(await service.verifiedChapters(10, 20, catalog, hash('b'))).toEqual(next);
    expect(await service.verifiedChapters(10, 20, catalog, hash('a'))).toBeNull();
    expect(await service.verifiedChapters(11, 20, catalog, hash('b'))).toBeNull();
    expect(await service.verifiedChapters(10, 20, { ...catalog, sourceBookId: '9' }, hash('b'))).toBeNull();
    await expect(service.observe(10, 20, catalog, hash('a'), snapshot)).rejects.toThrow('本地文件');
  });
  it('prevents a new reader from seeding changed IDs over an existing legacy file mapping', async () => {
    await pool.query('UPDATE book_serialization SET verified_chapters = null');
    await pool.query('INSERT INTO book_follows VALUES(2,20,null,$1,$2,$3)', [JSON.stringify(snapshot), catalog.sourceBookId, hash('a')]);
    await expect(service.observe(10, 20, catalog, hash('a'), [{ ...snapshot[0]!, id: '999' }], true)).rejects.toThrow('本地文件');
    expect(await service.verifiedChapters(10, 20, catalog, hash('a'))).toBeNull();
    await service.observe(10, 20, catalog, hash('a'), snapshot);
    expect(await service.verifiedChapters(10, 20, catalog, hash('a'))).toEqual(snapshot);
  });
  it('only corrects an unverified legacy source on manual confirmation without any existing mapping', async () => {
    const corrected = { ...catalog, sourceBookId: '9999999999999999', title: '正确书名' };
    await expect(service.observe(10, 20, corrected, hash('a'), snapshot, true)).rejects.toThrow('不同的原始来源');
    await pool.query('UPDATE book_serialization SET verified_chapters = null');
    await expect(service.observe(10, 20, corrected, hash('a'), snapshot)).rejects.toThrow('不同的原始来源');
    await pool.query("INSERT INTO book_follows VALUES (2,20,null,'[{}]')");
    await expect(service.observe(10, 20, corrected, hash('a'), snapshot, true)).rejects.toThrow('不同的原始来源');
    await pool.query('TRUNCATE book_follows');
    await service.observe(10, 20, corrected, hash('a'), snapshot, true);
    expect(await service.verifiedChapters(10, 20, corrected, hash('a'))).toEqual(snapshot);
    expect((await pool.query('SELECT aliases FROM book_serialization')).rows[0].aliases).toEqual([]);
  });
  it('does not mark initial imports, checks or identical writes as an update', async () => {
    await service.observe(10, 20, catalog, hash('a'), snapshot);
    await service.applied(10, 20, hash('a'), snapshot);
    expect((await service.query([10], user))[0]).toMatchObject({ revision: 0, unreadUpdate: false, status: 'ongoing' });
    await service.applied(10, 20, hash('b'), snapshot);
    await service.applied(10, 20, hash('b'), snapshot);
    expect((await service.query([10], user))[0]).toMatchObject({ revision: 1, unreadUpdate: true });
  });
  it('retains unread final chapters after completion and isolates readers', async () => {
    await service.applied(10, 20, hash('b'), snapshot);
    await service.observe(10, 20, { ...catalog, status: 'completed' }, hash('b'), snapshot);
    const [state] = await service.query([10], user);
    expect(state).toMatchObject({ status: 'completed', unreadUpdate: true });
    await service.acknowledge({ viewerId: 1, fileId: 20, revision: 1, fileHash: hash('b') }, user);
    expect((await service.query([10], user))[0]?.unreadUpdate).toBe(false);
    expect((await service.query([10], { ...user, id: 2 }))[0]?.unreadUpdate).toBe(true);
  });
  it('rejects another account and leaves later updates unread after stale reader acknowledgement', async () => {
    await service.applied(10, 20, hash('b'), snapshot);
    await service.applied(10, 20, hash('c'), snapshot);
    await service.acknowledge({ viewerId: 1, fileId: 20, revision: 1, fileHash: hash('b') }, user);
    expect((await service.query([10], user))[0]).toMatchObject({ revision: 2, unreadUpdate: true });
    await expect(service.acknowledge({ viewerId: 2, fileId: 20, revision: 2, fileHash: hash('c') }, user)).rejects.toThrow();
    await service.acknowledge({ viewerId: 1, fileId: 20, revision: 2, fileHash: hash('a') }, user);
    expect((await service.query([10], user))[0]?.unreadUpdate).toBe(true);
  });
  it('requires access before querying or acknowledging and respects user overrides', async () => {
    books.resolveSelectionToIds.mockRejectedValueOnce(new Error('Forbidden'));
    await expect(service.query([10], user)).rejects.toThrow('Forbidden');
    books.verifyFileAccess.mockRejectedValueOnce(new Error('Forbidden'));
    await expect(service.acknowledge({ viewerId: 1, fileId: 20, revision: 0, fileHash: hash('a') }, user)).rejects.toThrow('Forbidden');
    await pool.query("INSERT INTO book_follows VALUES(1,20,'completed')");
    expect((await service.query([10], user))[0]?.status).toBe('completed');
    expect((await service.query([10], { ...user, id: 2 }))[0]?.status).toBe('ongoing');
  });
  it('retains bounded verified aliases and rejects an unrelated source identity', async () => {
    await service.rememberAlias(10, 20, catalog.sourceBookId, '旧名');
    await service.rememberAlias(10, 20, '9999999999999999', '不相关');
    await service.observe(10, 20, { ...catalog, title: '新名' }, hash('a'), snapshot);
    expect((await pool.query('SELECT aliases FROM book_serialization')).rows[0].aliases).toEqual(['旧名', '当前书名']);
    await expect(service.observe(10, 20, { ...catalog, sourceBookId: '9999999999999999' }, hash('a'), snapshot)).rejects.toThrow();
    expect((await pool.query('SELECT source_book_id FROM book_serialization')).rows[0].source_book_id).toBe(catalog.sourceBookId);
  });
});
