import { Type } from 'class-transformer';
import { Equals, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

export class ReadingBridgeParams {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(2147483647)
  bookId!: number;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(2147483647)
  fileId!: number;
}

export class ReadingBridgeQuery {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(2147483647)
  audioBookId!: number;

  @IsIn(['read', 'listen'])
  direction!: 'read' | 'listen';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100000)
  page?: number;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  search?: string;
}

export class ReadingRecapDto {
  @Equals(true)
  consent!: boolean;
}
