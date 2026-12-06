import { describe, expect, it } from 'vitest';
import { mergeDailyStats } from './daily.js';

describe('mergeDailyStats', () => {
  it('adds local-today rows the heatmap omits and keeps source data', () => {
    const merged = mergeDailyStats(
      [
        {
          day: '2026-12-05',
          readingSeconds: 600,
          progressDelta: 1,
          eventsCount: 1,
          bySource: { bookorbit: 600, ios: 0, watchos: 0, android: 0, koreader: 0, kobo: 0 },
        },
      ],
      [{ day: '2026-12-06', readingSeconds: 300, progressDelta: 0, eventsCount: 1 }],
    );
    expect(merged.map((row) => row.day)).toEqual(['2026-12-05', '2026-12-06']);
    expect(merged[0].bySource?.bookorbit).toBe(600);
    expect(merged[1].readingSeconds).toBe(300);

    const noZeroing = mergeDailyStats(
      [{ day: '2026-12-06', readingSeconds: 600, progressDelta: 1, eventsCount: 1 }],
      [{ day: '2026-12-06', readingSeconds: 0, progressDelta: 0, eventsCount: 0 }],
    );
    expect(noZeroing[0].readingSeconds).toBe(600);
    expect(noZeroing[0].eventsCount).toBe(1);

    const mismatch = mergeDailyStats(
      [
        {
          day: '2026-12-06',
          readingSeconds: 600,
          progressDelta: 1,
          eventsCount: 1,
          bySource: { bookorbit: 300, ios: 0, watchos: 0, android: 0, koreader: 0, kobo: 0 },
        },
      ],
      [{ day: '2026-12-06', readingSeconds: 900, progressDelta: 2, eventsCount: 2 }],
    );
    expect(mismatch[0].readingSeconds).toBe(900);
    expect(mismatch[0].bySource).toBeUndefined();
  });
});
