import { IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';
import type { AddAudiobookUpNextItem } from '@bookorbit/types';

const MAX_ID = 2_147_483_647;

export class AddAudiobookUpNextItemDto {
  @IsInt()
  @Min(1)
  @Max(MAX_ID)
  bookId!: number;

  @IsOptional()
  @IsIn(['next', 'last'])
  placement?: AddAudiobookUpNextItem['placement'];
}
