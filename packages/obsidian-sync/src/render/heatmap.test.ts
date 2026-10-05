import { describe, expect, it } from 'vitest';
import { fetchHeatmapData, renderContributionGrid } from './heatmap.js';

describe('renderContributionGrid', () => {
  it('places Sunday at the end of its own week', () => {
    const days = Array.from({ length: 7 }, (_, index) => ({
      day: `2026-10-${String(5 + index).padStart(2, '0')}`,
      readingSeconds: 600,
      progressDelta: 1,
      eventsCount: 1,
    }));
    const grid = renderContributionGrid(days);
    expect(grid).toContain('Mon █');
    expect(grid).toContain('Sun █');
  });
});

describe('fetchHeatmapData', () => {
  it('keeps the merged rows inside the requested window', async () => {
    const client = {
      getReadingHeatmap: async () => [{ day: '2026-12-06', readingSeconds: 600, progressDelta: 1, eventsCount: 1 }],
      getDailyReading: async () => [{ day: '2026-12-07', readingSeconds: 1200, progressDelta: 2, eventsCount: 2 }],
    };
    const data = await fetchHeatmapData(client as never, 1);
    expect(data.days).toHaveLength(1);
    expect(data.days[0].day).toBe('2026-12-07');
  });
});
