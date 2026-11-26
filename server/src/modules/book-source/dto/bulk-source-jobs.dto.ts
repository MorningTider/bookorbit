import { ArrayMaxSize, ArrayMinSize, ArrayUnique, Equals, IsArray, IsIn, IsInt, IsOptional, Min } from 'class-validator';
import type { BookSourceBulkAction, BookSourceBulkRequest } from '@bookorbit/types';

export class BulkSourceJobsDto implements BookSourceBulkRequest {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(25)
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(1, { each: true })
  ids!: number[];

  @IsIn(['retry', 'delete-records', 'delete-books', 'delete-both'])
  action!: BookSourceBulkAction;

  @IsOptional()
  @Equals(true)
  confirmed?: boolean;
}
