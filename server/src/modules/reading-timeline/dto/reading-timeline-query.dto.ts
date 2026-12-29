import { Transform, Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import type { ActivityMediaBucket, ReadingStatsDevice, ReadingTimelineOrder } from '@bookorbit/types';
import { ACTIVITY_MEDIA_BUCKETS, READING_SESSION_SOURCES, READING_TIMELINE_DAYS_MAX, READING_TIMELINE_ORDERS } from '@bookorbit/types';

const DEVICES: readonly ReadingStatsDevice[] = [...READING_SESSION_SOURCES, 'unknown'];
const MAX_ID = 2_147_483_647;
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** What every Timeline answer can be narrowed by. */
export class ReadingTimelineFilterDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_ID)
  libraryId?: number;

  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() || undefined : value))
  @IsString()
  @MaxLength(200)
  search?: string;

  /** One title: linked editions of the book are included. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_ID)
  bookId?: number;

  @IsOptional()
  @IsIn(ACTIVITY_MEDIA_BUCKETS)
  medium?: ActivityMediaBucket;

  @IsOptional()
  @IsIn(DEVICES)
  device?: ReadingStatsDevice;
}

export class ReadingTimelineDayDto extends ReadingTimelineFilterDto {
  @IsOptional()
  @IsIn(READING_TIMELINE_ORDERS)
  order?: ReadingTimelineOrder;
}

export class ReadingTimelineDaysDto extends ReadingTimelineDayDto {
  /** A day, not included: older days when newest first, later days when oldest first. */
  @IsOptional()
  @Matches(DAY_PATTERN)
  cursor?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(READING_TIMELINE_DAYS_MAX)
  limit?: number;
}
