import { FANFIC_SITES, type FanficSite } from '@bookorbit/types';
import { Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsISO8601, IsOptional, IsString, Min, ValidateIf } from 'class-validator';

export class ReportFanficUpdateDto {
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @Type(() => Number)
  @IsInt()
  @Min(0)
  chapterCount?: number | null;

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsISO8601()
  updatedAt?: string | null;

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @Type(() => Number)
  @IsInt()
  @Min(0)
  wordCount?: number | null;

  @IsOptional()
  @IsString()
  @IsIn(FANFIC_SITES)
  site?: FanficSite;

  @IsOptional()
  @IsBoolean()
  unchanged?: boolean;
}
