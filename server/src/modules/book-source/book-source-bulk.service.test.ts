import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Test } from '@nestjs/testing';
import { Permission } from '@bookorbit/types';
import type { RequestUser } from '../../common/types/request-user';
import { BookSourceBulkService } from './book-source-bulk.service';
import { BookSourceJobService } from './book-source-job.service';
import { BookSourceJobRepository } from './book-source-job.repository';
import { TomatoRuntimeService } from './tomato-runtime.service';
import { BookService } from '../book/book.service';

describe('source task bulk actions', () => {
  const jobs = { get: vi.fn(), retry: vi.fn(), remove: vi.fn() };
  const repository = { hasOtherCacheConsumers: vi.fn() };
  const tomato = { removeResumeCache: vi.fn() };
  const books = { verifyBookAccess: vi.fn(), deleteBooks: vi.fn() };
  const user = { id: 1, active: true, isSuperuser: false, permissions: [Permission.LibraryUpload, Permission.BookRequestSelfFulfill] } as RequestUser;
  let service: BookSourceBulkService;
  beforeEach(async () => {
    for (const mock of [...Object.values(jobs), ...Object.values(books), ...Object.values(repository), ...Object.values(tomato)]) mock.mockReset();
    jobs.get.mockImplementation((id) => Promise.resolve({ id, status: 'completed', resultBookId: 10, retryable: true }));
    tomato.removeResumeCache.mockResolvedValue(true);
    const module = await Test.createTestingModule({
      providers: [
        BookSourceBulkService,
        { provide: BookSourceJobService, useValue: jobs },
        { provide: BookService, useValue: books },
        { provide: BookSourceJobRepository, useValue: repository },
        { provide: TomatoRuntimeService, useValue: tomato },
      ],
    }).compile();
    service = module.get(BookSourceBulkService);
  });
  it('keeps cache used by another task while deleting selected book files', async () => {
    jobs.get.mockResolvedValue({ id: 1, sourceBookId: '1234567890123456', status: 'completed', resultBookId: 10 });
    repository.hasOtherCacheConsumers.mockResolvedValue(true);
    const result = await service.run({ ids: [1], action: 'delete-books', confirmed: true }, { ...user, isSuperuser: true });
    expect(tomato.removeResumeCache).not.toHaveBeenCalled();
    expect(result.results[0]?.reason).toBe('shared-cache-retained');
    expect(jobs.remove).not.toHaveBeenCalled();
  });
  it('retains shared caches and removes only exclusively unused caches', async () => {
    jobs.get.mockResolvedValue({ id: 1, status: 'completed', resultBookId: 10, sourceBookId: '1234567890123456' });
    repository.hasOtherCacheConsumers.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const dto = { ids: [1], action: 'delete-books' as const, confirmed: true };
    const permitted = { ...user, isSuperuser: true };
    expect((await service.run(dto, permitted)).results[0]?.reason).toBe('shared-cache-retained');
    expect(tomato.removeResumeCache).not.toHaveBeenCalled();
    await service.run(dto, permitted);
    expect(tomato.removeResumeCache).toHaveBeenCalledExactlyOnceWith('1234567890123456');
  });
  it('requires book deletion permission before any mutation', async () => {
    await expect(service.run({ ids: [1], action: 'delete-both', confirmed: true }, user)).rejects.toThrow();
    expect(jobs.get).not.toHaveBeenCalled();
    expect(books.deleteBooks).not.toHaveBeenCalled();
  });
  it('requires deletion confirmation', async () => {
    await expect(service.run({ ids: [1], action: 'delete-records' }, user)).rejects.toThrow();
    expect(jobs.remove).not.toHaveBeenCalled();
  });
  it('removes only records when requested', async () => {
    const result = await service.run({ ids: [1, 2], action: 'delete-records', confirmed: true }, user);
    expect(result.results.every((item) => item.outcome === 'completed')).toBe(true);
    expect(jobs.remove).toHaveBeenCalledTimes(2);
    expect(books.deleteBooks).not.toHaveBeenCalled();
  });
  it('deduplicates shared books while removing selected records', async () => {
    const permitted = { ...user, permissions: [...user.permissions, Permission.LibraryDeleteBooks] };
    await service.run({ ids: [1, 2], action: 'delete-both', confirmed: true }, permitted);
    expect(books.deleteBooks).toHaveBeenCalledExactlyOnceWith([10], permitted);
    expect(jobs.remove).toHaveBeenCalledTimes(2);
  });
  it('preserves the record when imported files cannot be deleted', async () => {
    books.deleteBooks.mockRejectedValue(new Error('file busy'));
    const result = await service.run({ ids: [1], action: 'delete-both', confirmed: true }, { ...user, isSuperuser: true });
    expect(result.results[0]?.outcome).toBe('failed');
    expect(jobs.remove).not.toHaveBeenCalled();
  });
  it('does not retry uncertain imports or active tasks', async () => {
    jobs.get
      .mockResolvedValueOnce({ status: 'failed', retryable: false })
      .mockResolvedValueOnce({ status: 'downloading', retryable: true })
      .mockResolvedValueOnce({ status: 'failed', retryable: true });
    const result = await service.run({ ids: [1, 2, 3], action: 'retry' }, user);
    expect(result.results.map((item) => item.outcome)).toEqual(['skipped', 'skipped', 'completed']);
    expect(jobs.retry).toHaveBeenCalledExactlyOnceWith(3, user);
  });
  it('keeps other-user jobs and active tasks untouched', async () => {
    jobs.get.mockRejectedValueOnce(new Error('Forbidden')).mockResolvedValueOnce({ status: 'importing', resultBookId: 10 });
    const result = await service.run({ ids: [1, 2], action: 'delete-records', confirmed: true }, user);
    expect(result.results.map((item) => item.outcome)).toEqual(['failed', 'skipped']);
    expect(jobs.remove).not.toHaveBeenCalled();
  });
});
