import {
  IsIn,
  IsISO8601,
  IsString,
  Matches,
  Validate,
  ValidateIf,
  ValidatorConstraint,
  type ValidationArguments,
  type ValidatorConstraintInterface,
} from 'class-validator';

import { PUBLISHED_DATE_PRECISIONS, type PublishedDatePrecision } from '@bookorbit/types';

const DATE_KEY = /^(1[0-9]{3}|2[01][0-9]{2})-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/;

@ValidatorConstraint({ name: 'endsAfterStart' })
class EndsAfterStart implements ValidatorConstraintInterface {
  validate(endDate: unknown, { object }: ValidationArguments): boolean {
    return typeof endDate !== 'string' || endDate > (object as IssueDateDto).date;
  }

  defaultMessage(): string {
    return '$property must be after date';
  }
}

/** The date of a magazine issue, as exact as it is known. */
export class IssueDateDto {
  @IsString()
  @Matches(DATE_KEY)
  @IsISO8601({ strict: true })
  date!: string;

  @IsIn(PUBLISHED_DATE_PRECISIONS)
  precision!: PublishedDatePrecision;

  @ValidateIf((_, value) => value !== null)
  @IsString()
  @Matches(DATE_KEY)
  @IsISO8601({ strict: true })
  @Validate(EndsAfterStart)
  endDate!: string | null;
}
