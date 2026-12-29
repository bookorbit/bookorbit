/**
 * A book's length as its manifest reports it: what its tracks add up to when every one is measured,
 * else the length stored for the book, else what the measured tracks add up to.
 */
export function audiobookTotalDurationMs(measuredMs: number, everyTrackMeasured: boolean, storedSeconds: number | null | undefined): number {
  if (everyTrackMeasured || storedSeconds === null || storedSeconds === undefined) return measuredMs;
  return Math.round(storedSeconds * 1000);
}
