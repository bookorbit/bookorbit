import { Transform } from 'class-transformer';
import { IsBoolean, IsISO8601, IsOptional } from 'class-validator';

/** Without either filter, every notification is cleared. */
export class ClearNotificationsDto {
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => (value === 'true' ? true : value === 'false' ? false : value))
  @IsBoolean()
  readOnly?: boolean;

  /** Keeps anything that arrived or repeated after this moment, which the caller has not seen. */
  @IsOptional()
  @IsISO8601()
  updatedThrough?: string;
}
