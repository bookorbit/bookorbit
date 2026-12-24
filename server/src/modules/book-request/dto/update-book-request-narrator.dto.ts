import { MAX_BOOK_REQUEST_NARRATOR_LENGTH } from '@bookorbit/types';
import { IsString, MaxLength, ValidateIf } from 'class-validator';

export class UpdateBookRequestNarratorDto {
  /** The reader to ask for, or null to accept any recording. */
  @ValidateIf((_object, value) => value !== null)
  @IsString()
  @MaxLength(MAX_BOOK_REQUEST_NARRATOR_LENGTH)
  narrator!: string | null;
}
