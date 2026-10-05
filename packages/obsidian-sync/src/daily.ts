import type { UserDailyReadingStat } from './types.js';

/**
 * The heatmap zero-fills the UTC window; daily-reading carries rows the heatmap
 * omits, including the user's local today. Merge both, keeping heatmap source
 * breakdowns when the daily row does not carry them.
 */
export function mergeDailyStats(...lists: UserDailyReadingStat[][]): UserDailyReadingStat[] {
  const byDay = new Map<string, UserDailyReadingStat>();
  for (const list of lists) {
    for (const row of list) {
      const existing = byDay.get(row.day);
      byDay.set(row.day, {
        ...existing,
        ...row,
        readingSeconds: Math.max(existing?.readingSeconds ?? 0, row.readingSeconds),
        eventsCount: Math.max(existing?.eventsCount ?? 0, row.eventsCount),
        progressDelta: row.progressDelta !== 0 ? row.progressDelta : (existing?.progressDelta ?? 0),
        bySource: row.bySource ?? existing?.bySource,
      });
    }
  }
  return [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day));
}
