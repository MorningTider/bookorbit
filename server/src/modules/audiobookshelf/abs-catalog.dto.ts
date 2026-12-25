import { BadRequestException } from '@nestjs/common';
import { Transform, Type } from 'class-transformer';
import { Allow, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

export const CATALOG_LIMIT = 100;

export class AbsCatalogParams {
  @Transform(({ value }) => (typeof value === 'string' && /^[1-9]\d{0,9}$/.test(value) ? Number(value) : NaN))
  @IsInt()
  @Min(1)
  @Max(2147483647)
  id: number;
}

export class AbsCatalogQuery {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(2147483647)
  limit?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(1000000)
  page?: number;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  sort?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2048)
  filter?: string;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  q?: string;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  include?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(2147483647)
  library?: number;

  @IsOptional()
  @IsIn(['1', '0', 'true', 'false'])
  desc?: string;

  @IsOptional()
  @IsIn(['1', '0', 'true', 'false'])
  minified?: string;

  @Allow() collapseseries?: string;
  @Allow() t?: string;
  @Allow() expanded?: string;
}

export function catalogPage(query: AbsCatalogQuery, defaultLimit = 50) {
  return {
    limit: Math.min(query.limit === 0 ? CATALOG_LIMIT : (query.limit ?? defaultLimit), CATALOG_LIMIT),
    page: query.page ?? 0,
    sortBy: query.sort,
    sortDesc: query.desc === '1' || query.desc === 'true',
    filterBy: query.filter,
    mediaType: 'book',
    minified: query.minified === '1' || query.minified === 'true',
    collapseseries: false,
    include: query.include ?? '',
  };
}

export type CatalogPage = ReturnType<typeof catalogPage>;

export interface CatalogFilter {
  authorId?: number;
  seriesId?: number;
  noSeries?: boolean;
  tracks?: 'single' | 'multi';
  genre?: string;
  tag?: string;
  narrator?: string;
  language?: string;
  progress?: string;
}

export function catalogFilter(filter?: string): CatalogFilter {
  if (!filter || filter === 'all' || filter === 'media.audiobook') return {};
  const split = filter.indexOf('.');
  if (split < 1) throw new BadRequestException('Unsupported filter');
  const key = filter.slice(0, split);
  const raw = filter.slice(split + 1);
  const progress = ['finished', 'not-finished', 'not-started', 'in-progress'];
  if (key === 'progress' && progress.includes(raw)) return { progress: raw };
  // ABS encodes filter values as Base64. Some clients send decimal IDs directly.
  const isId = key === 'authors' || key === 'series';
  if (!/^[\w +/-]+={0,2}$/.test(raw)) throw new BadRequestException('Invalid filter value');
  const value = isId && /^\d+$/.test(raw) ? raw : Buffer.from(raw.replaceAll(' ', '+'), 'base64').toString('utf8');
  if (!value || value.includes('\0') || value.includes('\ufffd')) throw new BadRequestException('Invalid filter value');
  if (key === 'series' && value === 'no-series') return { noSeries: true };
  if (key === 'progress' && progress.includes(value)) return { progress: value };
  if (key === 'tracks' && (value === 'single' || value === 'multi')) return { tracks: value };
  if (key === 'media' && value === 'audiobook') return {};
  if (isId) {
    if (!/^[1-9]\d{0,9}$/.test(value) || Number(value) > 2147483647) throw new BadRequestException('Invalid filter ID');
    return key === 'authors' ? { authorId: Number(value) } : { seriesId: Number(value) };
  }
  switch (key) {
    case 'genres':
      return { genre: value };
    case 'tags':
      return { tag: value };
    case 'narrators':
      return { narrator: value };
    case 'languages':
      return { language: value };
    default:
      throw new BadRequestException('Unsupported filter');
  }
}
