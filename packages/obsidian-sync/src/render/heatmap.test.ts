import { describe, expect, it } from 'vitest';
import { renderContributionGrid } from './heatmap.js';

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
