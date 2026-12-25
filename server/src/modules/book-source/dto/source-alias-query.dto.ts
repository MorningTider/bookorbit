import { IsInt, IsString, Matches, MaxLength, Min, MinLength } from 'class-validator';
import { Type } from 'class-transformer';
export class SourceAliasQuery {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  libraryId!: number;

  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title!: string;
}

export class FanqiePreviewParams {
  @IsString()
  @Matches(/^\d{10,25}$/)
  bookId!: string;
}
