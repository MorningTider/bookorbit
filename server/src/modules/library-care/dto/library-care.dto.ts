import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { LIBRARY_CARE_SCOPES, type LibraryCareScope } from '@bookorbit/types';

export class LibraryCareQuery {
  @IsIn(LIBRARY_CARE_SCOPES)
  scope!: LibraryCareScope;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  cursor?: string;
}
