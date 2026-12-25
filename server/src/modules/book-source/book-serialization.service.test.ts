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
      'CREATE TABLE users(id integer PRIMARY KEY); CREATE TABLE books(id integer PRIMARY KEY); CREATE TABLE book_files(id integer PRIMARY KEY); CREATE TABLE book_follows(user_id integer, file_id integer, status_override varchar(20))',
    );
    for (const file of ['0139_source-serialization.sql', '0140_source-serialization-indexes.sql'])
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
    await service.observe(10, 20, catalog, hash('a'));
  });
  afterAll(async () => {
    await pool?.end();
    await admin?.query('DROP SCHEMA IF EXISTS serialization_test CASCADE');
    await admin?.end();
  });
  it('only trusts the exact hash of an applied revision when a second reader checks the shared file', async () => {
    expect(await service.observe(10, 20, catalog, hash('a'))).toEqual({ matchesAppliedRevision: false });
    await service.applied(10, 20, hash('b'));
    expect(await service.observe(10, 20, catalog, hash('c'))).toEqual({ matchesAppliedRevision: false });
    expect(await service.observe(10, 20, catalog, hash('b'))).toEqual({ matchesAppliedRevision: true });
  });
  it('does not mark initial imports, checks or identical writes as an update', async () => {
    await service.observe(10, 20, catalog, hash('a'));
    await service.applied(10, 20, hash('a'));
    expect((await service.query([10], user))[0]).toMatchObject({ revision: 0, unreadUpdate: false, status: 'ongoing' });
    await service.applied(10, 20, hash('b'));
    await service.applied(10, 20, hash('b'));
    expect((await service.query([10], user))[0]).toMatchObject({ revision: 1, unreadUpdate: true });
  });
  it('retains unread final chapters after completion and isolates readers', async () => {
    await service.applied(10, 20, hash('b'));
    await service.observe(10, 20, { ...catalog, status: 'completed' }, hash('b'));
    const [state] = await service.query([10], user);
    expect(state).toMatchObject({ status: 'completed', unreadUpdate: true });
    await service.acknowledge({ viewerId: 1, fileId: 20, revision: 1, fileHash: hash('b') }, user);
    expect((await service.query([10], user))[0]?.unreadUpdate).toBe(false);
    expect((await service.query([10], { ...user, id: 2 }))[0]?.unreadUpdate).toBe(true);
  });
  it('rejects another account and leaves later updates unread after stale reader acknowledgement', async () => {
    await service.applied(10, 20, hash('b'));
    await service.applied(10, 20, hash('c'));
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
    await service.observe(10, 20, { ...catalog, title: '新名' }, hash('a'));
    expect((await pool.query('SELECT aliases FROM book_serialization')).rows[0].aliases).toEqual(['旧名', '当前书名']);
    await expect(service.observe(10, 20, { ...catalog, sourceBookId: '9999999999999999' }, hash('a'))).rejects.toThrow();
    expect((await pool.query('SELECT source_book_id FROM book_serialization')).rows[0].source_book_id).toBe(catalog.sourceBookId);
  });
});
