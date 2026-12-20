import type { AchievementCutoff } from '../achievement-cutoff';

export interface AchievementAward {
  key: string;
  context: Record<string, unknown> | null;
}

export interface EvaluationContext {
  userId: number;
  isSuperuser: boolean;
  eventName: string;
  timeZone: string;
  /** Reading before this no longer counts; null when the user never reset their achievements. */
  cutoff: AchievementCutoff | null;
  payload: Record<string, unknown>;
}

export interface IAchievementEvaluator {
  supports(eventName: string): boolean;
  evaluate(ctx: EvaluationContext, earnedKeys: Set<string>): Promise<AchievementAward[]>;
}
