const REAL_PERCENTAGE_TOLERANCE = 0.00001;
export const MIN_MEANINGFUL_READING_SECONDS = 300;
// The first page of a 20-page comic is 5%.
export const OPENING_PROGRESS_PERCENT = 5;

// PostgreSQL real can store 99.95 as 99.949996; whole-number thresholds retain exact comparisons.
export function minimumProgressAtThreshold(threshold: number): number {
  return Number.isInteger(threshold) ? threshold : threshold - REAL_PERCENTAGE_TOLERANCE;
}

export function hasReachedProgressThreshold(progress: number, threshold: number): boolean {
  return progress >= minimumProgressAtThreshold(threshold);
}

export function isMeaningfulReadingSession(durationSeconds: number, progressDelta: number | null | undefined): boolean {
  return durationSeconds >= MIN_MEANINGFUL_READING_SECONDS || (progressDelta ?? 0) >= 1;
}
