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
  const repository = { get: vi.fn(), candidates: vi.fn(), files: vi.fn(), latest: vi.fn(), save: vi.fn() };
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
