import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Test } from '@nestjs/testing';
import { ForbiddenException } from '@nestjs/common';
import type { RequestUser } from '../../common/types/request-user';
import { BookFollowService } from './book-follow.service';
import { BookFollowRepository } from './book-follow.repository';
import { BookService } from '../book/book.service';
import { MetadataService } from '../metadata/metadata.service';
import { DownloadSourcePolicy } from './download-source-policy.service';
import { JobChangesService } from '../jobs/job-changes.service';

describe('manual follow status metadata synchronization', () => {
  const sourceBookId = '1234567890123456';
  const repository = { get: vi.fn(), candidates: vi.fn(), files: vi.fn(), latest: vi.fn(), save: vi.fn(), enqueue: vi.fn() };
  const books = { verifyBookAccess: vi.fn(), verifyFileAccess: vi.fn() };
  const metadata = { synchronizeSerializationTags: vi.fn() };
  const policy = { enabled: vi.fn(), assertEnabled: vi.fn() };
  const changes = { notify: vi.fn() };
  const user = { id: 1, active: true, isSuperuser: true } as RequestUser;
  let service: BookFollowService;
  beforeEach(async () => {
    for (const object of [repository, books, metadata, policy, changes]) for (const mock of Object.values(object)) mock.mockReset();
    const row = { id: 2, bookId: 10, fileId: 20, sourceBookId, sourceStatus: 'ongoing', statusOverride: null, chapters: [] };
    repository.get.mockResolvedValue(row);
    repository.save.mockImplementation((_user, _book, input) => Promise.resolve({ ...row, ...input }));
    repository.candidates.mockResolvedValue([{ sourceBookId }]);
    repository.files.mockResolvedValue([]);
    repository.latest.mockResolvedValue(null);
    books.verifyFileAccess.mockResolvedValue({ id: 20, bookId: 10, format: 'epub' });
    policy.enabled.mockResolvedValue(true);
    const module = await Test.createTestingModule({
      providers: [
        BookFollowService,
        { provide: BookFollowRepository, useValue: repository },
        { provide: BookService, useValue: books },
        { provide: MetadataService, useValue: metadata },
        { provide: DownloadSourcePolicy, useValue: policy },
        { provide: JobChangesService, useValue: changes },
      ],
    }).compile();
    service = module.get(BookFollowService);
  });
  it('does not overwrite an existing subscription on import', async () => {
    await service.afterImport(10, sourceBookId, user, true);
    expect(repository.save).not.toHaveBeenCalled();
    expect(repository.enqueue).not.toHaveBeenCalled();
  });
  it('exposes unconfirmed opt-in, preserves it on ordinary checks and honors explicit opt-out', async () => {
    repository.get.mockResolvedValue({
      id: 2,
      bookId: 10,
      fileId: 20,
      sourceBookId,
      sourceStatus: 'unknown',
      statusOverride: null,
      autoEnabled: false,
      activateAfterCheck: true,
      chapters: [],
    });
    repository.enqueue.mockResolvedValue({ id: 5, status: 'queued' });
    expect((await service.get(10, user)).follow).toMatchObject({ activateAfterCheck: true, autoEnabled: false });
    await service.enqueue(10, 'check', user);
    expect(repository.save).not.toHaveBeenCalled();
    expect(repository.enqueue).toHaveBeenCalledWith(expect.objectContaining({ activateAfterCheck: true }), 'check');
    await service.save(10, { fileId: 20, sourceBookId }, user);
    expect(repository.save.mock.calls[0]![2].autoEnabled).toBeUndefined();
    await service.save(10, { fileId: 20, sourceBookId, autoEnabled: false }, user);
    expect(repository.save.mock.calls[1]![2].autoEnabled).toBe(false);
  });
  it.each([true, false])('defers activation after import until the baseline check (requested=%s)', async (requested) => {
    repository.get.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
    repository.files.mockResolvedValue([{ id: 20 }]);
    repository.enqueue.mockResolvedValue({ id: 5, status: 'queued' });
    await service.afterImport(10, sourceBookId, user, requested);
    expect(repository.save).toHaveBeenCalledWith(1, 10, expect.objectContaining({ activateAfterCheck: requested, autoEnabled: false }), undefined);
    expect(repository.enqueue).toHaveBeenCalledWith(expect.objectContaining({ fileId: 20 }), 'check');
  });
  it.each([
    { override: 'completed' as const, expected: 'completed' },
    { override: 'ongoing' as const, expected: 'ongoing' },
    { override: null, expected: 'ongoing' },
  ])('synchronizes the effective saved status before returning: $override', async ({ override, expected }) => {
    await service.save(10, { fileId: 20, sourceBookId, statusOverride: override }, user);
    expect(metadata.synchronizeSerializationTags).toHaveBeenCalledWith(10, expected);
    expect(metadata.synchronizeSerializationTags.mock.invocationCallOrder[0]).toBeGreaterThan(repository.save.mock.invocationCallOrder[0]!);
    expect(changes.notify).toHaveBeenCalledWith({ type: 'book-follow', ownerId: 1, state: true });
  });
  it('uses the persisted source status when an override is cleared', async () => {
    repository.save.mockResolvedValue({ sourceStatus: 'completed', statusOverride: null });
    await service.save(10, { fileId: 20, sourceBookId, statusOverride: null }, user);
    expect(metadata.synchronizeSerializationTags).toHaveBeenCalledWith(10, 'completed');
  });
  const pending = {
    id: 2,
    bookId: 10,
    fileId: 20,
    sourceBookId,
    sourceStatus: 'completed',
    statusOverride: null,
    availableChapters: 2,
    autoEnabled: true,
    chapters: [],
  };
  it.each([true, undefined, false])('respects the existing final update subscription on save with autoEnabled=%s', async (autoEnabled) => {
    repository.get.mockResolvedValue(pending);
    await service.save(10, { fileId: 20, sourceBookId, statusOverride: null, autoEnabled }, user);
    expect(repository.save).toHaveBeenCalledWith(1, 10, expect.objectContaining({ autoEnabled: autoEnabled !== false }), undefined);
  });
  it.each([
    { autoEnabled: false },
    { availableChapters: 0 },
    { fileId: 21 },
    { sourceBookId: '1234567890123457' },
    { statusOverride: 'ongoing' },
    { sourceStatus: 'unknown' },
  ])('does not start a new final update for a previously ineligible target %j', async (change) => {
    repository.get.mockResolvedValue({ ...pending, ...change });
    await expect(service.save(10, { fileId: 20, sourceBookId, statusOverride: null, autoEnabled: true }, user)).rejects.toThrow('仅明确连载');
    expect(repository.save).not.toHaveBeenCalled();
  });
  it('ends the pending final update when manually marking the book completed', async () => {
    repository.get.mockResolvedValue(pending);
    await service.save(10, { fileId: 20, sourceBookId, statusOverride: 'completed' }, user);
    expect(repository.save).toHaveBeenCalledWith(1, 10, expect.objectContaining({ autoEnabled: false }), undefined);
  });
  it('checks writability on the subscribed file when there are multiple editions', async () => {
    repository.get.mockResolvedValue(pending);
    repository.files.mockResolvedValue([{ id: 19 }, { id: 20 }]);
    books.verifyFileAccess.mockResolvedValue({ id: 20, bookId: 10, libraryId: 7, readOnly: true, format: 'epub' });
    expect((await service.get(10, user)).readOnly).toBe(true);
    expect(books.verifyFileAccess).toHaveBeenCalledWith(20, user);
  });
  it('does not change tags if settings cannot be saved', async () => {
    repository.save.mockRejectedValue(new Error('settings conflict'));
    await expect(service.save(10, { fileId: 20, sourceBookId, statusOverride: 'completed' }, user)).rejects.toThrow('settings conflict');
    expect(metadata.synchronizeSerializationTags).not.toHaveBeenCalled();
    expect(changes.notify).not.toHaveBeenCalled();
  });
  it('does not change settings or tags without library edit access', async () => {
    books.verifyBookAccess.mockRejectedValue(new ForbiddenException());
    await expect(service.save(10, { fileId: 20, sourceBookId, statusOverride: 'completed' }, user)).rejects.toThrow(ForbiddenException);
    expect(repository.save).not.toHaveBeenCalled();
    expect(metadata.synchronizeSerializationTags).not.toHaveBeenCalled();
  });
  it('rejects automatic updates in a read-only library before saving settings', async () => {
    books.verifyFileAccess.mockResolvedValue({ id: 20, bookId: 10, libraryId: 7, readOnly: true, format: 'epub' });
    await expect(service.save(10, { fileId: 20, sourceBookId, autoEnabled: true }, user)).rejects.toThrow(ForbiddenException);
    expect(repository.save).not.toHaveBeenCalled();
  });
  it('allows manual completion metadata in a read-only library with automatic updates disabled', async () => {
    books.verifyFileAccess.mockResolvedValue({ id: 20, bookId: 10, libraryId: 7, readOnly: true, format: 'epub' });
    await service.save(10, { fileId: 20, sourceBookId, statusOverride: 'completed' }, user);
    expect(repository.save).toHaveBeenCalledWith(1, 10, expect.objectContaining({ autoEnabled: false }), undefined);
    expect(metadata.synchronizeSerializationTags).toHaveBeenCalledWith(10, 'completed');
  });
});
