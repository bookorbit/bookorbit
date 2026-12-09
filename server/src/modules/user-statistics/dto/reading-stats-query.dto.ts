import { IsOptional, IsString, Matches } from 'class-validator';

import { UserStatisticsFilterQueryDto } from './user-statistics-filter-query.dto';

export const READING_STATS_PERIOD_PATTERN = /^(\d{4}|last-12-months)$/;

export class ReadingStatsQueryDto extends UserStatisticsFilterQueryDto {
  /** A four-digit year or `last-12-months`; the current year in the reader's zone when omitted. */
  @IsOptional()
  @IsString()
  @Matches(READING_STATS_PERIOD_PATTERN)
  period?: string;
}
