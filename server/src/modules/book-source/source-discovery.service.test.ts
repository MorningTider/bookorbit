import { Test } from '@nestjs/testing';
import { BadRequestException, ForbiddenException, ValidationPipe } from '@nestjs/common';
import { Permission } from '@bookorbit/types';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { RequestUser } from '../../common/types/request-user';
import { PERMISSION_KEY } from '../../common/decorators/require-permission.decorator';
import { safeFetch } from '../../common/utils/safe-fetch';
import { DownloadSourcePolicy } from './download-source-policy.service';
import { FanqieFollowCatalog } from './fanqie-follow-catalog';
import { GithubSourceService } from './github-source.service';
import { QidianChapterSource } from './qidian-chapter-source';
import { TomatoRuntimeService } from './tomato-runtime.service';
import { SourceDiscoveryService } from './source-discovery.service';
import { SourceDiscoveryController } from './source-discovery.controller';
import { SourceCatalogParams, SourceCatalogQuery, SourceSearchPageQuery } from './dto/source-discovery.dto';
import { AcquireTomatoDto } from './dto/acquire-tomato.dto';

vi.mock('../../common/utils/safe-fetch', () => ({ safeFetch: vi.fn() }));

const user = { id: 9 } as RequestUser;
const bookId = '7290175791344651298';
const policy = { enabled: vi.fn(), assertEnabled: vi.fn() };
const fanqie = { fetch: vi.fn() };
const qidian = { catalog: vi.fn() };
const tomato = { binaryHealth: vi.fn() };
const github = { status: vi.fn() };
let controller: SourceDiscoveryController;
beforeEach(async () => {
  vi.resetAllMocks();
  policy.enabled.mockResolvedValue(true);
  tomato.binaryHealth.mockResolvedValue('available');
  github.status.mockResolvedValue({ enabled: true, configured: true });
  const module = await Test.createTestingModule({
    controllers: [SourceDiscoveryController],
    providers: [
      SourceDiscoveryService,
      { provide: DownloadSourcePolicy, useValue: policy },
      { provide: FanqieFollowCatalog, useValue: fanqie },
      { provide: QidianChapterSource, useValue: qidian },
      { provide: TomatoRuntimeService, useValue: tomato },
      { provide: GithubSourceService, useValue: github },
    ],
  }).compile();
  controller = module.get(SourceDiscoveryController);
});

describe('source discovery', () => {
  it('rejects unrelated sources, unbounded pagination, client URLs, and coerced follow input', async () => {
    expect(Reflect.getMetadata(PERMISSION_KEY, SourceDiscoveryController)).toEqual([Permission.LibraryUpload, Permission.BookRequestSelfFulfill]);
    const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
    for (const [metatype, value] of [
      [SourceCatalogParams, { source: 'github', bookId }],
      [SourceCatalogQuery, { offset: 10000 }],
      [SourceSearchPageQuery, { query: '小说', offset: 50 }],
      [SourceSearchPageQuery, { query: '小说', offset: 10, url: 'http://localhost/' }],
      [AcquireTomatoDto, { bookId, autoFollow: 'true' }],
      [AcquireTomatoDto, { bookId, autoFollow: null }],
    ] as const) {
      await expect(pipe.transform(value, { type: 'body', metatype })).rejects.toThrow(BadRequestException);
    }
    await expect(pipe.transform({ bookId, autoFollow: true }, { type: 'body', metatype: AcquireTomatoDto })).resolves.toMatchObject({
      autoFollow: true,
    });
  });
  it('returns at most forty chapters and only offers public links to unlocked chapters', async () => {
    fanqie.fetch.mockResolvedValue({
      title: '书',
      restrictedChapters: 1,
      chapters: Array.from({ length: 41 }, (_, i) => ({ id: String(i + 1), title: '章', restricted: i === 1, webReaderLocked: i === 2 })),
    });
    const page = await controller.catalog({ source: 'fanqie', bookId }, {}, user);
    expect(page).toMatchObject({ nextOffset: 40, total: 41, excluded: 1, webLocked: 1 });
    expect(page.chapters).toHaveLength(40);
    expect(page.chapters[0]?.sampleUrl).toBe('https://fanqienovel.com/reader/1');
    expect(page.chapters[1]).toEqual({ id: '2', title: '章', access: 'restricted' });
    expect(page.chapters[2]).toEqual({ id: '3', title: '章', access: 'web-locked' });
    expect((await controller.catalog({ source: 'fanqie', bookId }, { offset: 40 }, user)).chapters).toHaveLength(1);
    qidian.catalog.mockResolvedValue({ title: '书', chapters: [{ id: '1', title: '章' }], excludedChapters: 3 });
    await expect(controller.catalog({ source: 'qidian', bookId: '123' }, {}, user)).resolves.toMatchObject({
      total: 4,
      excluded: 3,
      chapters: [{ sampleUrl: 'https://m.qidian.com/chapter/123/1/' }],
    });
  });
  it('prevents access to a disabled provider before starting any request', async () => {
    policy.assertEnabled.mockRejectedValue(new ForbiddenException());
    await expect(controller.catalog({ source: 'fanqie', bookId }, {}, user)).rejects.toThrow(ForbiddenException);
    await expect(controller.more({ query: '书', offset: 10 }, user)).rejects.toThrow(ForbiddenException);
    expect(fanqie.fetch).not.toHaveBeenCalled();
    expect(safeFetch).not.toHaveBeenCalled();
  });
  it('bounds follow-up searches and stops after the fourth continuation', async () => {
    vi.mocked(safeFetch).mockImplementation(() =>
      Promise.resolve(
        Response.json({ code: 0, data: { ret_data: Array.from({ length: 12 }, (_, i) => ({ book_id: String(10000000000 + i), title: '书' })) } }),
      ),
    );
    const page = await controller.more({ query: '书', offset: 10 }, user);
    expect(page.nextOffset).toBe(20);
    expect(page.items).toHaveLength(10);
    expect(new URL(vi.mocked(safeFetch).mock.calls[0]![0]).searchParams.get('offset')).toBe('10');
    expect((await controller.more({ query: '书', offset: 40 }, user)).nextOffset).toBeNull();
  });
  it('checks enabled sources independently, coalesces probes and never exposes downloader paths', async () => {
    tomato.binaryHealth.mockResolvedValue('unavailable');
    vi.mocked(safeFetch).mockImplementation((url) =>
      Promise.resolve(url.includes('qidian') ? new Response('<title>验证</title>') : Response.json({ code: 0, data: { ret_data: [] } })),
    );
    const [rows] = await Promise.all([controller.health(user), controller.health(user)]);
    expect(rows).toMatchObject([
      { source: 'fanqie', state: 'available', downloader: 'unavailable' },
      { source: 'qidian', state: 'unavailable' },
      { source: 'github', state: 'available' },
    ]);
    expect(safeFetch).toHaveBeenCalledTimes(2);
    policy.enabled.mockResolvedValue(false);
    expect((await controller.health(user))[0]?.state).toBe('disabled');
    expect(safeFetch).toHaveBeenCalledTimes(2);
  });
});
