import { stackArrivals } from './dashboard-arrivals.calculations';

const NOW = Date.parse('2026-12-14T12:00:00Z');
const hoursAgo = (hours: number) => new Date(NOW - hours * 3_600_000);
const issue = (id: number, hours: number, seriesId = 1) => ({ id, addedAt: hoursAgo(hours), seriesId, seriesName: `Magazine ${seriesId}` });
const book = (id: number, hours: number) => ({ id, addedAt: hoursAgo(hours), seriesId: null, seriesName: null });

describe('stackArrivals', () => {
  it('gathers the issues of one import behind the newest of them', () => {
    const result = stackArrivals([issue(9, 1), issue(8, 1), book(7, 2), issue(6, 3), issue(5, 3, 2)], 10);

    expect(result.bookIds).toEqual([9, 7, 5]);
    expect(result.stacks).toEqual([{ bookId: 9, seriesId: 1, name: 'Magazine 1', count: 3 }]);
  });

  it('keeps issues that arrived on different days apart', () => {
    const result = stackArrivals([issue(3, 0), issue(2, 168), issue(1, 336)], 10);

    expect(result).toEqual({ bookIds: [3, 2, 1], stacks: [] });
  });

  it('counts a whole import even where the shelf is full', () => {
    const result = stackArrivals([issue(5, 0), book(4, 1), book(3, 1), issue(2, 2), issue(1, 2)], 2);

    expect(result.bookIds).toEqual([5, 4]);
    expect(result.stacks[0]?.count).toBe(3);
  });
});
