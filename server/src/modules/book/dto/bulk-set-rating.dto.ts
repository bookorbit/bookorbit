import { PERSONAL_RATING_VALUES } from '@bookorbit/types';
import { IsIn, IsOptional } from 'class-validator';
import { BulkSelectionDto } from './bulk-selection.dto';

export class BulkSetRatingDto extends BulkSelectionDto {
  @IsOptional()
  @IsIn([...PERSONAL_RATING_VALUES])
  rating?: number | null;
}
