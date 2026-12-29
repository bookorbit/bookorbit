import { Transform, Type } from 'class-transformer';
import { IsArray, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min, ValidateIf } from 'class-validator';
import type { ReadingAttemptOutcome, ReadingHistorySort } from '@bookorbit/types';
import { PERSONAL_RATING_VALUES, READING_ATTEMPT_OUTCOMES, READING_HISTORY_PAGE_SIZE_MAX, READING_HISTORY_SORTS } from '@bookorbit/types';

const MAX_ID = 2_147_483_647;

/** A period, and one library when asked: a calendar year, optionally narrowed to one of its quarters. Neither means all time. */
export class ReadingHistoryPeriodQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1000)
  @Max(9999)
  year?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(4)
  quarter?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_ID)
  libraryId?: number;
}

export class ReadingHistoryQueryDto extends ReadingHistoryPeriodQueryDto {
  /** Repeat the parameter or separate with commas. Defaults to completed reads only. */
  @IsOptional()
  @Transform(({ value }) => (Array.isArray(value) ? value : typeof value === 'string' ? value.split(',').filter(Boolean) : []))
  @IsArray()
  @IsIn(READING_ATTEMPT_OUTCOMES, { each: true })
  outcomes?: ReadingAttemptOutcome[];

  @IsOptional()
  @IsString()
  @MaxLength(200)
  search?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  bookId?: number;

  @IsOptional()
  @IsIn(READING_HISTORY_SORTS)
  sort?: ReadingHistorySort;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(READING_HISTORY_PAGE_SIZE_MAX)
  limit?: number;
}

export class UpdateReadRatingDto {
  /** Half-star increments from 0.5 to 5, or null to clear this read's rating. */
  @ValidateIf((_, value) => value !== null)
  @IsIn([...PERSONAL_RATING_VALUES])
  rating!: number | null;
}
