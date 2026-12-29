import { estimateBookSeconds, resolveSecondsPerPage, seededOrder, seriesWindow, takeNewWorks } from './dashboard-book-widget.calculations';

describe('resolveSecondsPerPage', () => {
  it('keeps a believable pace and falls back for none, a skim or a book left open', () => {
    expect(resolveSecondsPerPage(48)).toBe(48);
    expect(resolveSecondsPerPage(null)).toBe(90);
    expect(resolveSecondsPerPage(2)).toBe(90);
    expect(resolveSecondsPerPage(4_000)).toBe(90);
    expect(resolveSecondsPerPage(Number.NaN)).toBe(90);
  });
});

describe('estimateBookSeconds', () => {
  it('times prose by its pages and an audiobook by its own length', () => {
    expect(estimateBookSeconds({ fileFormat: 'epub', pageCount: 100, durationSeconds: 500 }, 60)).toBe(6_000);
    expect(estimateBookSeconds({ fileFormat: 'm4b', pageCount: 100, durationSeconds: 500 }, 60)).toBe(500);
  });

  it('says nothing about a comic, or a book without a length', () => {
    expect(estimateBookSeconds({ fileFormat: 'cbz', pageCount: 100, durationSeconds: null }, 60)).toBeNull();
    expect(estimateBookSeconds({ fileFormat: 'epub', pageCount: null, durationSeconds: null }, 60)).toBeNull();
    expect(estimateBookSeconds({ fileFormat: 'm4b', pageCount: 300, durationSeconds: 0 }, 60)).toBeNull();
  });
});

describe('seededOrder', () => {
  it('gives one order per seed whatever order the items came in', () => {
    const items = [1, 2, 3, 4, 5, 6, 7, 8];
    const monday = seededOrder(items, '2026-12-14', (item) => item);
    expect(seededOrder([...items].reverse(), '2026-12-14', (item) => item)).toEqual(monday);
    expect(seededOrder(items, '2026-12-15', (item) => item)).not.toEqual(monday);
    expect([...monday].sort()).toEqual(items);
  });
});

describe('takeNewWorks', () => {
  it('takes each work once and remembers what it took', () => {
    const taken = new Set(['g1']);
    const items = [{ workKey: 'g1' }, { workKey: 'b2' }, { workKey: 'b2' }, { workKey: 'b3' }, { workKey: 'b4' }];
    expect(takeNewWorks(items, taken, 2)).toEqual([{ workKey: 'b2' }, { workKey: 'b3' }]);
    expect([...taken]).toEqual(['g1', 'b2', 'b3']);
  });
});

describe('seriesWindow', () => {
  const slots = Array.from({ length: 20 }, (_, index) => index + 1);
  const at = (current: number) => seriesWindow(slots, (slot) => slot === current, 8);

  it('keeps two books before the current one', () => {
    expect(at(10)).toEqual([8, 9, 10, 11, 12, 13, 14, 15]);
  });

  it('stays inside the series at either end', () => {
    expect(at(1)[0]).toBe(1);
    expect(at(20)).toEqual([13, 14, 15, 16, 17, 18, 19, 20]);
    expect(at(99)[0]).toBe(1);
  });

  it('returns a short series whole', () => {
    expect(seriesWindow([1, 2, 3], (slot) => slot === 3, 8)).toEqual([1, 2, 3]);
  });
});
