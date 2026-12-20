import { IsString, MaxLength } from 'class-validator';

import { STATISTICS_LENS_MAX_LENGTH } from '@bookorbit/types';

import { StatisticsFilterQueryDto } from './statistics-filter-query.dto';

/** The query string of the lens list endpoints: which books (`lens`) over which libraries. */
export class StatisticsBooksScopeDto extends StatisticsFilterQueryDto {
  @IsString()
  @MaxLength(STATISTICS_LENS_MAX_LENGTH)
  lens!: string;
}
