import { IMPORT_CLASSIFICATION_FIELDS, type ImportClassificationField, type ImportClassificationRule } from '@bookorbit/types';
import { ArrayMaxSize, IsArray, IsIn, IsString, Matches, MaxLength } from 'class-validator';
import { IsOptionalNotNull } from './optional-not-null.decorator';

export class ImportClassificationRuleDto implements ImportClassificationRule {
  @IsIn(IMPORT_CLASSIFICATION_FIELDS)
  field!: ImportClassificationField;

  @IsString()
  @MaxLength(160)
  @Matches(/\S/)
  contains!: string;

  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @MaxLength(100, { each: true })
  @Matches(/\S/, { each: true })
  genres!: string[];

  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @MaxLength(100, { each: true })
  @Matches(/\S/, { each: true })
  tags!: string[];

  @IsOptionalNotNull()
  @IsString()
  @Matches(/\S/)
  @MaxLength(200)
  series?: string;
}
