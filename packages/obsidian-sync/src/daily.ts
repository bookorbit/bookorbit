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
      const readingSeconds = Math.max(existing?.readingSeconds ?? 0, row.readingSeconds);
      const bySource = row.bySource ?? existing?.bySource;
      const sourceTotal = bySource ? Object.values(bySource).reduce((sum, value) => sum + value, 0) : null;
      byDay.set(row.day, {
        ...existing,
        ...row,
        readingSeconds,
        eventsCount: Math.max(existing?.eventsCount ?? 0, row.eventsCount),
        progressDelta: row.progressDelta !== 0 ? row.progressDelta : (existing?.progressDelta ?? 0),
        bySource: sourceTotal === readingSeconds ? bySource : undefined,
      });
    }
  }
  return [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day));
}
