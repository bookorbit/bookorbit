import { ArrayMaxSize, IsArray, IsInt, Max, Min } from 'class-validator';
import { AUDIOBOOK_UP_NEXT_MAX } from '@bookorbit/types';

const MAX_ID = 2_147_483_647;

export class ReplaceAudiobookUpNextDto {
  @IsArray()
  @ArrayMaxSize(AUDIOBOOK_UP_NEXT_MAX)
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(MAX_ID, { each: true })
  bookIds!: number[];
}
