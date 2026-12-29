import type { StopMedium, StopStage } from '@bookorbit/types';
import { IsIn, IsOptional } from 'class-validator';

import { ReadingStatsQueryDto } from './reading-stats-query.dto';

export const STOP_STAGES: readonly StopStage[] = ['before-25', '25-to-50', '50-to-75', 'after-75'];
export const STOP_MEDIA: readonly StopMedium[] = ['all', 'reading', 'listening'];

export class StoppedBooksQueryDto extends ReadingStatsQueryDto {
  @IsIn(STOP_STAGES)
  stage!: StopStage;

  @IsOptional()
  @IsIn(STOP_MEDIA)
  medium?: StopMedium;
}
