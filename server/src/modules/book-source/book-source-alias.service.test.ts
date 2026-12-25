import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Test } from '@nestjs/testing';
import { BookSourceAliasService } from './book-source-alias.service';
import { BookFollowRepository } from './book-follow.repository';
import { LibraryService } from '../library/library.service';
import { FanqieFollowCatalog } from './fanqie-follow-catalog';
import { DownloadSourcePolicy } from './download-source-policy.service';
import type { RequestUser } from '../../common/types/request-user';

describe('source alias hints', () => {
  const libraries = { verifyAccessLevel: vi.fn() };
  const repository = { sourceIdentitiesByTitle: vi.fn() };
  const catalog = { fetch: vi.fn(), preview: vi.fn() };
  const policy = { assertEnabled: vi.fn() };
  const user = { id: 1 } as RequestUser;
  let service: BookSourceAliasService;
  beforeEach(async () => {
    for (const value of [libraries, repository, catalog, policy]) for (const mock of Object.values(value)) mock.mockReset();
    repository.sourceIdentitiesByTitle.mockResolvedValue([{ sourceBookId: '1234567890123456' }]);
    catalog.fetch.mockResolvedValue({ title: '新书名' });
    const module = await Test.createTestingModule({
      providers: [
        BookSourceAliasService,
        { provide: LibraryService, useValue: libraries },
        { provide: BookFollowRepository, useValue: repository },
        { provide: FanqieFollowCatalog, useValue: catalog },
        { provide: DownloadSourcePolicy, useValue: policy },
      ],
    }).compile();
    service = module.get(BookSourceAliasService);
  });
  it('coalesces public detail requests but rechecks source permission even on a cache hit', async () => {
    const id = '1234567890123456';
    catalog.preview.mockRejectedValueOnce(new Error('timeout')).mockResolvedValue({ providerId: id });
    await expect(service.preview(id, user)).rejects.toThrow('timeout');
    const requests = await Promise.all([service.preview(id, user), service.preview(id, user)]);
    expect(requests).toEqual([{ providerId: id }, { providerId: id }]);
    policy.assertEnabled.mockRejectedValueOnce(new Error('disabled'));
    await expect(service.preview(id, user)).rejects.toThrow('disabled');
    expect(catalog.preview).toHaveBeenCalledTimes(2);
    expect(policy.assertEnabled).toHaveBeenCalledTimes(4);
  });
  it('uses only original identities in the accessible destination library', async () => {
    expect(await service.find({ libraryId: 5, title: ' 旧书名 ' }, user)).toEqual({ hints: [{ sourceBookId: '1234567890123456', title: '新书名' }] });
    expect(libraries.verifyAccessLevel).toHaveBeenCalledExactlyOnceWith(user, 5, 'editor');
    expect(repository.sourceIdentitiesByTitle).toHaveBeenCalledExactlyOnceWith(5, '旧书名');
    expect(catalog.fetch).toHaveBeenCalledWith('1234567890123456', expect.any(AbortSignal));
  });
  it('does not leak hints from inaccessible libraries or disabled providers', async () => {
    libraries.verifyAccessLevel.mockRejectedValueOnce(new Error('Forbidden'));
    await expect(service.find({ libraryId: 5, title: '旧书名' }, user)).rejects.toThrow();
    expect(repository.sourceIdentitiesByTitle).not.toHaveBeenCalled();
    policy.assertEnabled.mockRejectedValueOnce(new Error('Disabled'));
    await expect(service.find({ libraryId: 5, title: '旧书名' }, user)).rejects.toThrow();
    expect(catalog.fetch).not.toHaveBeenCalled();
  });
  it('does not guess identities when there is no saved provenance', async () => {
    repository.sourceIdentitiesByTitle.mockResolvedValue([]);
    expect(await service.find({ libraryId: 5, title: '相似书名' }, user)).toEqual({ hints: [] });
    expect(catalog.fetch).not.toHaveBeenCalled();
  });
});
