import { BadGatewayException } from '@nestjs/common';
import { MetadataProviderKey, type MetadataCandidate, type FanqieBookInfo } from '@bookorbit/types';
import { fanqieCover } from './fanqie-cover';

export function fanqieSearchUrl(query: string, offset = 0) {
  const url = new URL('https://api-lf.fanqiesdk.com/api/novel/channel/homepage/search/search/v1/');
  url.searchParams.set('offset', String(offset));
  url.searchParams.set('aid', '1967');
  url.searchParams.set('q', query);
  return url;
}

export function mapFanqieResults(data: unknown): MetadataCandidate[] {
  if (!data || typeof data !== 'object') throw new BadGatewayException('番茄返回了无法识别的数据');
  const response = data as { code?: number; data?: { ret_data?: unknown[] } };
  if (response.code !== 0 || !Array.isArray(response.data?.ret_data)) throw new BadGatewayException('番茄搜索暂不可用');
  return response.data.ret_data.slice(0, 10).flatMap((row: unknown) => {
    if (!row || typeof row !== 'object') return [];
    const item = row as Record<string, unknown>;
    if (typeof item.book_id !== 'string' || !/^\d{10,25}$/.test(item.book_id) || typeof item.title !== 'string') return [];
    const coverUrl = fanqieCover(item.thumb_url);
    const fanqie: FanqieBookInfo = {};
    const score = Number(item.score);
    if ((typeof item.score === 'string' || typeof item.score === 'number') && score > 0 && score <= 10) fanqie.score = score;
    if (item.creation_status === '0' || item.creation_status === 0) fanqie.status = 'completed';
    if (item.creation_status === '1' || item.creation_status === 1) fanqie.status = 'ongoing';
    const aliases = [item.alias, item.original_title, ...(Array.isArray(item.aliases) ? item.aliases.slice(0, 8) : [])].filter(
      (name): name is string => typeof name === 'string' && !!name.trim() && name.length <= 100,
    );
    if (aliases.length) fanqie.aliases = aliases;
    return [
      {
        provider: MetadataProviderKey.FANQIE,
        providerId: item.book_id,
        ...(Object.keys(fanqie).length ? { fanqie } : {}),
        title: item.title,
        authors: typeof item.author === 'string' && item.author ? [item.author] : [],
        description: typeof item.abstract === 'string' ? item.abstract : undefined,
        genres: typeof item.category === 'string' && item.category ? [item.category] : [],
        language: 'zh',
        ...(coverUrl ? { coverUrl } : {}),
        sourceUrl: `https://fanqienovel.com/page/${item.book_id}`,
      },
    ];
  });
}
