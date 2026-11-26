import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsInt, Matches, Min } from 'class-validator';
import type { BookSerializationReadRequest } from '@bookorbit/types';

export class SerializationBadgeQueryDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(1, { each: true })
  bookIds!: number[];
}

export class SerializationReadDto implements BookSerializationReadRequest {
  @IsInt()
  @Min(1)
  viewerId!: number;
  @IsInt()
  @Min(1)
  fileId!: number;
  @IsInt()
  @Min(0)
  revision!: number;
  @Matches(/^[a-f0-9]{64}$/)
  fileHash!: string;
}
