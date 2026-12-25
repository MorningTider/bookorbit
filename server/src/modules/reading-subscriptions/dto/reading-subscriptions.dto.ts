import { Type } from 'class-transformer';
import { IsInt, Max, Min, IsIn, IsBoolean } from 'class-validator';
import type { ReadingAlertOptions, ReadingSubscriptionKind } from '@bookorbit/types';

export class ReadingTargetDto {
  @IsIn(['author', 'series']) kind!: ReadingSubscriptionKind;
  @Type(() => Number) @IsInt() @Min(1) @Max(2147483647) targetId!: number;
}
export class ReadingListDto {
  @Type(() => Number) @IsInt() @Min(1) @Max(1000000) page = 1;
}
export class ReadingAlertDto implements ReadingAlertOptions {
  @IsBoolean() updates!: boolean;
  @IsBoolean() failures!: boolean;
  @IsBoolean() completions!: boolean;
  @IsBoolean() newBooks!: boolean;
  @IsBoolean() digest!: boolean;
  @IsBoolean() inApp!: boolean;
  @IsBoolean() desktop!: boolean;
  @IsBoolean() digestEmail!: boolean;
}
