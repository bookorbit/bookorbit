import { PERSONAL_RATING_VALUES, type UpdatePersonalRatingRequest } from '@bookorbit/types';
import { IsIn, ValidateIf } from 'class-validator';

export class UpdatePersonalRatingDto implements UpdatePersonalRatingRequest {
  @ValidateIf((_, value) => value !== null)
  @IsIn([...PERSONAL_RATING_VALUES])
  rating!: number | null;
}
