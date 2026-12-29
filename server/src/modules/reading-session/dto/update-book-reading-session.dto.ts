import { IsDateString, IsInt, IsNumber, IsOptional, Max, Min } from 'class-validator';

/** Only the fields that change are sent. */
export class UpdateBookReadingSessionDto {
  /** Moving the start moves the end with it. */
  @IsOptional()
  @IsDateString()
  startedAt?: string;

  /** The time spent. The end becomes the start plus this. */
  @IsOptional()
  @IsInt()
  @Min(10)
  @Max(86_400)
  durationSeconds?: number;

  /** Where the session ended, in percent. Null clears it. */
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100)
  endProgress?: number | null;
}
