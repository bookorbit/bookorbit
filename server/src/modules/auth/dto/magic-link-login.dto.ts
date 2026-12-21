import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class MagicLinkLoginDto {
  @IsString()
  @MinLength(1)
  @MaxLength(512)
  token: string;

  @IsOptional()
  @IsString()
  @MaxLength(2048)
  turnstileToken?: string;
}
