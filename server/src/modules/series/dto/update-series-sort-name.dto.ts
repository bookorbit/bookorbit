import { Transform } from 'class-transformer';
import { IsString, MaxLength, ValidateIf } from 'class-validator';

import { SERIES_SORT_NAME_MAX_LENGTH, type UpdateSeriesSortNameRequest } from '@bookorbit/types';

export class UpdateSeriesSortNameDto implements UpdateSeriesSortNameRequest {
  /** A string sets a manual Sort Name; null or blank returns the series to an automatic one. */
  @ValidateIf((_object, value) => value !== null)
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(SERIES_SORT_NAME_MAX_LENGTH)
  sortName!: string | null;
}
