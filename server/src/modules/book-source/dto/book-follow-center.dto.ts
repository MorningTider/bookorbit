import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import type { MyFollowAction, MyFollowFilter } from '@bookorbit/types';

export class FollowPageDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(1_000_000) page = 1;
}
export class FollowListDto extends FollowPageDto {
  @IsOptional() @IsIn(['all', 'enabled', 'paused', 'available', 'review', 'completed', 'failed']) filter: MyFollowFilter = 'all';
  @IsOptional() @IsString() @MaxLength(150) q?: string;
}
export class FollowBatchDto {
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(20)
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(2147483647, { each: true })
  bookIds!: number[];
  @IsIn(['check', 'enable', 'pause', 'interval']) action!: MyFollowAction;
  @ValidateIf((dto: FollowBatchDto) => dto.action === 'interval' || dto.intervalHours !== undefined)
  @IsInt()
  @Min(1)
  @Max(168)
  intervalHours?: number;
}
