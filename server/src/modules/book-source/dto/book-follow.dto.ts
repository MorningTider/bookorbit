import { IsBoolean, IsIn, IsInt, IsOptional, IsString, Matches, Min } from 'class-validator';
import type { SerializationStatus } from '@bookorbit/types';

export class BookFollowSettingsDto {
  @IsInt()
  @Min(1)
  fileId!: number;

  @IsString()
  @Matches(/^\d{10,25}$/)
  sourceBookId!: string;

  @IsOptional()
  @IsBoolean()
  autoEnabled?: boolean;

  @IsOptional()
  @IsIn(['unknown', 'ongoing', 'completed'])
  statusOverride?: SerializationStatus | null;

  @IsOptional()
  @IsBoolean()
  resetBaseline?: boolean;
}

export class BookFollowOperationDto {
  @IsIn(['check', 'update'])
  operation!: 'check' | 'update';
}
