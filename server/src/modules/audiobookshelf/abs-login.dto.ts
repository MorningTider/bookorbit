import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class AbsLoginDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  username: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(1024)
  password: string;
}
