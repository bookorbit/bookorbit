import { FANFIC_SITES, type FanficSite } from '@bookorbit/types';
import { Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsISO8601, IsOptional, IsString, Min, ValidateIf } from 'class-validator';

export class UpsertFanficWatchDto {
  @IsBoolean()
  enabled!: boolean;

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @Type(() => Number)
  @IsInt()
  @Min(0)
  baselineChapterCount?: number | null;

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsISO8601()
  baselineUpdatedAt?: string | null;

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @Type(() => Number)
  @IsInt()
  @Min(0)
  baselineWordCount?: number | null;

  @IsOptional()
  @IsString()
  @IsIn(FANFIC_SITES)
  site?: FanficSite;
}
