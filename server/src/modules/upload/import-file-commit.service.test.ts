import { describe, expect, it, vi } from 'vitest';
import { Test } from '@nestjs/testing';
import { ConflictException, ForbiddenException } from '@nestjs/common';
import { FileLockService, bookOperationLockKey } from '../../common/services/file-lock.service';
import type { RequestUser } from '../../common/types/request-user';
import { ImportFileCommitService } from './import-file-commit.service';

it('serializes confirmed replacements with the same book merge and rename lock', async () => {
  const locks = new FileLockService();
  const service = new ImportFileCommitService({} as never, {} as never, {} as never, {} as never, {} as never, {} as never, locks, {} as never);
  const commit = vi.fn().mockResolvedValue({ bookId: 42 });
  Reflect.set(service, 'replaceLocked', commit);
  let release!: () => void;
  const holder = locks.withLock(bookOperationLockKey(42), () => new Promise<void>((resolve) => (release = resolve)));
  await vi.waitFor(() => expect(release).toBeTypeOf('function'));
  const input = { bookId: 42, fileId: 7, expectedSha256: 'a'.repeat(64), incoming: '/staged', format: 'epub' };
  const user = { id: 1 } as RequestUser;
  const replacing = service.replace(input, user);
  await Promise.resolve();
  expect(commit).not.toHaveBeenCalled();
  release();
  await holder;
  await expect(replacing).resolves.toEqual({ bookId: 42 });
  expect(commit).toHaveBeenCalledExactlyOnceWith(input, user);
  expect(locks.isLocked(bookOperationLockKey(42))).toBe(false);
});

describe('failed confirmed replacements', () => {
  it('rejects read-only paths before inspecting or publishing an incoming file', async () => {
    const locks = new FileLockService();
    const query = {
      from: vi.fn(),
      innerJoin: vi.fn(),
      where: vi.fn(),
      limit: vi.fn().mockResolvedValue([{ file: { format: 'epub', absolutePath: '/read-only/book.epub' }, libraryId: 7, root: '/read-only' }]),
    };
    query.from.mockReturnValue(query);
    query.innerJoin.mockReturnValue(query);
    query.where.mockReturnValue(query);
    const beginFileWrites = vi.fn().mockRejectedValue(new ForbiddenException('This library is read-only.'));
    const module = await Test.createTestingModule({
      providers: [
        {
          provide: ImportFileCommitService,
          useFactory: () =>
            new ImportFileCommitService(
              { select: vi.fn().mockReturnValue(query) } as never,
              {} as never,
              {} as never,
              { fileVersion: vi.fn().mockResolvedValue({ bookId: 42, sha256: 'a'.repeat(64) }) } as never,
              {} as never,
              {} as never,
              locks,
              { beginFileWrites } as never,
            ),
        },
      ],
    }).compile();
    await expect(
      module.get(ImportFileCommitService).replace(
        {
          bookId: 42,
          fileId: 7,
          expectedSha256: 'a'.repeat(64),
          incoming: '/must-not-be-opened',
          format: 'epub',
          expectedLocation: { absolutePath: '/original/book.epub', root: '/original', libraryId: 7, folderId: 5 },
        },
        { id: 1 } as RequestUser,
      ),
    ).rejects.toThrow(ConflictException);
    expect(beginFileWrites).not.toHaveBeenCalled();
    await expect(
      module
        .get(ImportFileCommitService)
        .replace({ bookId: 42, fileId: 7, expectedSha256: 'a'.repeat(64), incoming: '/must-not-be-opened', format: 'epub' }, {
          id: 1,
        } as RequestUser),
    ).rejects.toThrow(ForbiddenException);
    expect(beginFileWrites).toHaveBeenCalledWith(['/read-only/book.epub'], [7]);
    expect(locks.isLocked(bookOperationLockKey(42))).toBe(false);
    await module.close();
  });
  it('releases the book lock when validation or publication fails', async () => {
    const locks = new FileLockService();
    const service = new ImportFileCommitService({} as never, {} as never, {} as never, {} as never, {} as never, {} as never, locks, {} as never);
    Reflect.set(service, 'replaceLocked', vi.fn().mockRejectedValue(new Error('Changed file')));
    await expect(
      service.replace({ bookId: 42, fileId: 7, expectedSha256: 'a'.repeat(64), incoming: '/staged', format: 'epub' }, { id: 1 } as RequestUser),
    ).rejects.toThrow('Changed file');
    expect(locks.isLocked(bookOperationLockKey(42))).toBe(false);
  });
});
