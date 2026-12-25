import { BadGatewayException } from '@nestjs/common';
import { MetadataProviderKey } from '@bookorbit/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const fetchWithThrottle = vi.hoisted(() => vi.fn());
vi.mock('../../fetch-with-throttle', () => ({ fetchWithThrottle }));

import { FanqieProvider, mapFanqieResults } from './fanqie.provider';

describe('FanqieProvider', () => {
  beforeEach(() => fetchWithThrottle.mockReset());

  it('maps Chinese book results and rejects unsafe cover URLs', () => {
    const results = mapFanqieResults({
      code: 0,
      data: {
        ret_data: [
          {
            book_id: '7290175791344651298',
            title: '剑来',
            author: '烽火戏诸侯',
            abstract: '简介',
            category: '玄幻',
            thumb_url: 'https://p6-tt.bytecdn.cn/cover.jpg',
          },
          { book_id: '123456789012', title: '无封面', thumb_url: 'http://127.0.0.1/secret.jpg' },
          { book_id: 'bad', title: '无效ID' },
        ],
      },
    });

    expect(results).toHaveLength(2);
    expect(results[0]).toMatchObject({
      provider: MetadataProviderKey.FANQIE,
      providerId: '7290175791344651298',
      title: '剑来',
      authors: ['烽火戏诸侯'],
      description: '简介',
      genres: ['玄幻'],
      coverUrl: 'https://p6-novel.byteimg.com/cover.jpg',
    });
    expect(results[1]).not.toHaveProperty('coverUrl');
  });

  it('rejects failed responses and uses the expected search endpoint', async () => {
    expect(() => mapFanqieResults({ code: 12, data: { ret_data: [] } })).toThrow(BadGatewayException);
    fetchWithThrottle.mockResolvedValue({ ok: true, json: () => Promise.resolve({ code: 0, data: { ret_data: [] } }) });
    const provider = new FanqieProvider({ getConfig: () => Promise.resolve({ fanqie: { enabled: true } }) } as never);

    await expect(provider.search({ title: '剑来', author: '烽火戏诸侯' })).resolves.toEqual([]);
    const requestUrl = String(fetchWithThrottle.mock.calls[0]?.[0]);
    expect(requestUrl).toContain('/api/novel/channel/homepage/search/search/v1/');
    expect(requestUrl).toContain('aid=1967');
    expect(new URL(requestUrl).searchParams.get('q')).toBe('剑来 烽火戏诸侯');
  });

  it('finds a combined app title by its alternate names without duplicating the original provider ID', async () => {
    const provider = new FanqieProvider({ getConfig: () => Promise.resolve({ fanqie: { enabled: true } }) } as never);
    const target = {
      book_id: '7166580408522378292',
      title: '天师在此，奇门风水震天下',
      author: '大茄子',
      abstract: '【已改变多部短剧：风水天师、奇门风水大天师、天师在此，奇门风水震天下、民间风水师笔记等】',
      creation_status: '0',
      score: '8.5',
    };
    const other = { book_id: '7013254821524278302', title: '民间风水师' };
    const response = (ret_data: unknown[]) => ({ ok: true, json: () => Promise.resolve({ code: 0, data: { ret_data } }) });
    fetchWithThrottle.mockResolvedValueOnce(response([other])).mockResolvedValue(response([other, target]));
    const title = '民间风水师笔记（奇门风水大天师）';
    const result = await provider.search({ title, sourceBrowse: true });
    expect(result.map((r) => r.providerId)).toEqual([target.book_id, other.book_id]);
    expect(result[0]).toMatchObject({ title: target.title, fanqie: { status: 'completed', score: 8.5 } });
    expect(fetchWithThrottle).toHaveBeenCalledTimes(3);
    await provider.search({ title, sourceBrowse: true });
    expect(fetchWithThrottle).toHaveBeenCalledTimes(4);
  });
  it('does not make a remote request while disabled', async () => {
    const provider = new FanqieProvider({ getConfig: () => Promise.resolve({ fanqie: { enabled: false } }) } as never);

    await expect(provider.search({ title: '剑来' })).resolves.toEqual([]);
    expect(fetchWithThrottle).not.toHaveBeenCalled();
  });
});
