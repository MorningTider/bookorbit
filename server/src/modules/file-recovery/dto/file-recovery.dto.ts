import { Type } from 'class-transformer';
import { IsBoolean, IsInt, IsOptional, Max, Min } from 'class-validator';
export class RecoveryPageDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(2147483647) before?: number;
}
export class RecoveryPreferencesDto {
  @IsBoolean() enabled!: boolean;
}
