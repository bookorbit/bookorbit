import { IsOptional, IsString, Matches } from 'class-validator';
import type { ResetAchievementsRequest } from '@bookorbit/types';

export class ResetAchievementsDto implements ResetAchievementsRequest {
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  countFrom?: string;
}
