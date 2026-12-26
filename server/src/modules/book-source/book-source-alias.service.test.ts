import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Test } from '@nestjs/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import { DB } from '../../db/db.module';
import * as schema from '../../db/schema';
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
    expect(repository.sourceIdentitiesByTitle).toHaveBeenCalledExactlyOnceWith(5, '旧书名', user);
    expect(catalog.fetch).toHaveBeenCalledWith('1234567890123456', expect.any(AbortSignal));
  });
  it('filters title and alias candidates in the database before consulting the source', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    const db = drizzle({ client: { query } as never, schema });
    const module = await Test.createTestingModule({ providers: [BookFollowRepository, { provide: DB, useValue: db }] }).compile();
    const identities = module.get(BookFollowRepository);
    repository.sourceIdentitiesByTitle.mockImplementation(identities.sourceIdentitiesByTitle.bind(identities));
    const reader = {
      ...user,
      isSuperuser: false,
      contentFilters: { includeTagIds: [11], includeGenreIds: [12], excludeTagIds: [13], excludeGenreIds: [14], exemptRequestsFromUserId: user.id },
    };
    expect(await service.find({ libraryId: 5, title: '旧书名' }, reader)).toEqual({ hints: [] });
    expect(catalog.fetch).not.toHaveBeenCalled();
    expect(query).toHaveBeenCalledOnce();
    const [{ text }, params] = query.mock.calls[0] as [{ text: string }, unknown[]];
    expect(text).toContain('not exists (select 1 from "book_tags"');
    expect(text).toContain('not exists (select 1 from "book_genres"');
    expect(text).toContain('"book_request_subscribers"');
    expect(params).toEqual(expect.arrayContaining(['present', 5, 11, 12, 13, 14, user.id]));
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
  it('does not look up blank titles after checking access', async () => {
    await expect(service.find({ libraryId: 5, title: '   ' }, user)).resolves.toEqual({ hints: [] });
    expect(libraries.verifyAccessLevel).toHaveBeenCalledExactlyOnceWith(user, 5, 'editor');
    expect(repository.sourceIdentitiesByTitle).not.toHaveBeenCalled();
    expect(catalog.fetch).not.toHaveBeenCalled();
  });
});
