import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsOptional, Max, Min, ValidateIf } from 'class-validator';

import { type IssueYear, SERIES_BOOK_SORTS, SERIES_UNIT_CLASSES, type SeriesBookSort, type SeriesUnitClass } from '@bookorbit/types';

import { SORT_DIRECTIONS, type SortDirection } from './list-series.dto';

export class ListSeriesBooksDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  page?: number = 0;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  size?: number = 50;

  @IsOptional()
  @IsIn(SERIES_BOOK_SORTS)
  sort?: SeriesBookSort = 'seriesIndex';

  @IsOptional()
  @IsIn(SORT_DIRECTIONS)
  order?: SortDirection = 'asc';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  libraryId?: number;

  /** Fold linked editions into one card, the one this user read last, else the main one. Released clients never send it. */
  @IsOptional()
  @Transform(({ value }) => value === 'true' || value === true)
  @IsBoolean()
  collapseLinked?: boolean;

  /** `volume` lists volumes with unclassified books, `chapter` chapters with issues; omitted lists all. Sent only to series-units servers. */
  @IsOptional()
  @IsIn(SERIES_UNIT_CLASSES)
  unit?: SeriesUnitClass;

  /** Issues of one year of a magazine, or `none` for those without a date. Sent only to servers with `magazines`. */
  @IsOptional()
  @Transform(({ value }) => (value === 'none' ? value : Number(value)))
  @ValidateIf((dto: ListSeriesBooksDto) => dto.year !== 'none')
  @IsInt()
  @Min(1000)
  @Max(2200)
  year?: IssueYear;
}
