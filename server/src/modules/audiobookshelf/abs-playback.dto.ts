import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsInt, IsNumber, IsObject, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import { AbsCatalogParams } from './abs-catalog.dto';

export class AbsSessionsQuery {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(2147483647)
  user?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100000)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  itemsPerPage?: number;
}

export class AbsTrackParams extends AbsCatalogParams {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(2147483647)
  fileId: number;
}

export class AbsBookmarkDto {
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  @Max(2_147_483_647)
  time: number;

  @IsString()
  @Matches(/\S/)
  @MaxLength(500)
  title: string;
}

export class AbsBookmarkParams extends AbsCatalogParams {
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  @Max(2_147_483_647)
  time: number;
}

export class AbsLegacyTrackParams extends AbsCatalogParams {
  @Matches(/^[1-9]\d{0,9}\.[a-z0-9]{2,4}$/)
  filename: string;
}

export class AbsPlayDto {
  @IsOptional()
  @IsObject()
  deviceInfo?: Record<string, unknown>;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  mediaPlayer?: string;

  @IsOptional()
  @IsBoolean()
  forceDirectPlay?: boolean;

  @IsOptional()
  @IsBoolean()
  forceTranscode?: boolean;

  @IsOptional()
  @IsBoolean()
  preferDirectPlay?: boolean;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @MaxLength(128, { each: true })
  supportedMimeTypes?: string[];
}

class AbsPositionDto {
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(2_147_483_647)
  currentTime?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  duration?: number;
}

export class AbsSyncDto extends AbsPositionDto {
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(2_147_483_647)
  timeListened?: number;
}

export class AbsProgressDto extends AbsPositionDto {
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1)
  progress?: number;

  @IsOptional()
  @IsBoolean()
  isFinished?: boolean;

  @IsOptional()
  @IsBoolean()
  hideFromContinueListening?: boolean;

  @IsOptional()
  @IsInt()
  @Min(0)
  startedAt?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  finishedAt?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  lastUpdate?: number;
}
