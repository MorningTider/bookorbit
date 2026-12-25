import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import type { NovelSource } from '@bookorbit/types';

export class SourceCatalogParams {
  @IsIn(['fanqie', 'qidian'])
  source!: NovelSource;

  @IsString()
  @Matches(/^[1-9]\d{0,24}$/)
  bookId!: string;
}

export class SourceCatalogQuery {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(9999)
  offset?: number;
}

export class SourceSearchPageQuery {
  @IsString()
  @Matches(/\S/)
  @MaxLength(200)
  query!: string;

  @Type(() => Number)
  @IsIn([10, 20, 30, 40])
  offset!: number;
}
