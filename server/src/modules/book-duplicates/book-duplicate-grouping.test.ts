import { groupDuplicatePairs, type DuplicateGroupingPair } from './book-duplicate-grouping';

const exact = (bookIdA: number, bookIdB: number): DuplicateGroupingPair => ({
  bookIdA,
  bookIdB,
  reasons: ['exact_metadata', 'fuzzy_metadata'],
  titleSimilarity: 1,
});
const fuzzy = (bookIdA: number, bookIdB: number, titleSimilarity: number): DuplicateGroupingPair => ({
  bookIdA,
  bookIdB,
  reasons: ['fuzzy_metadata'],
  titleSimilarity,
});

describe('groupDuplicatePairs', () => {
  it('chains copies that agree on series position into one group rooted at the lowest id', () => {
    const roots = groupDuplicatePairs(
      [fuzzy(4, 9, 0.9), exact(9, 12)],
      [
        { bookId: 4, seriesId: 1, seriesIndex: '1' },
        { bookId: 12, seriesId: 1, seriesIndex: '1.0' },
      ],
    );

    expect(Object.fromEntries(roots)).toEqual({ 4: 4, 9: 4, 12: 4 });
  });

  it('keeps issue 1 of two runs apart, and joins two copies of one run', () => {
    const roots = groupDuplicatePairs(
      [exact(1, 2), exact(1, 3)],
      [
        { bookId: 1, seriesId: 1, seriesIndex: '1', seriesUnit: 'issue', seriesVolumeIndex: '2' },
        { bookId: 2, seriesId: 1, seriesIndex: '1', seriesUnit: 'issue', seriesVolumeIndex: '3' },
        { bookId: 3, seriesId: 1, seriesIndex: '001', seriesUnit: 'issue', seriesVolumeIndex: '02' },
      ],
    );

    expect(Object.fromEntries(roots)).toEqual({ 1: 1, 3: 1 });
  });

  it('never lets a copy without series data bridge two volumes, keeping its strongest match', () => {
    const positions = [
      { bookId: 1, seriesId: 7, seriesIndex: '1' },
      { bookId: 2, seriesId: 7, seriesIndex: '2' },
    ];

    expect(Object.fromEntries(groupDuplicatePairs([fuzzy(2, 3, 0.91), exact(1, 3)], positions))).toEqual({ 1: 1, 3: 1 });
    expect(Object.fromEntries(groupDuplicatePairs([fuzzy(1, 3, 0.88), fuzzy(2, 3, 0.95)], positions))).toEqual({ 2: 2, 3: 2 });
  });

  it('refuses a join between groups that each already hold a different position', () => {
    const roots = groupDuplicatePairs(
      [exact(1, 2), exact(3, 4), fuzzy(2, 3, 0.9)],
      [
        { bookId: 1, seriesId: 7, seriesIndex: '4' },
        { bookId: 4, seriesId: 7, seriesIndex: '5' },
      ],
    );

    expect(Object.fromEntries(roots)).toEqual({ 1: 1, 2: 1, 3: 3, 4: 3 });
  });

  it('joins matching file hashes even when their series positions disagree', () => {
    const roots = groupDuplicatePairs(
      [{ bookIdA: 5, bookIdB: 6, reasons: ['file_hash'], titleSimilarity: null }],
      [
        { bookId: 5, seriesId: 2, seriesIndex: '1' },
        { bookId: 6, seriesId: 2, seriesIndex: '2' },
      ],
    );

    expect(Object.fromEntries(roots)).toEqual({ 5: 5, 6: 5 });
  });

  describe('issues of one magazine', () => {
    const issue = (bookId: number, orderDate: string | null, seriesIndex: string | null = null) => ({
      bookId,
      seriesId: 7,
      seriesIndex,
      seriesUnit: 'issue',
      orderDate,
    });
    const group = (pairs: DuplicateGroupingPair[], positions: ReturnType<typeof issue>[]) =>
      Object.fromEntries(groupDuplicatePairs(pairs, positions));

    it('are copies at one date and apart at two, with no number on either', () => {
      expect(group([exact(1, 2), exact(1, 3)], [issue(1, '1928-07-01'), issue(2, '1928-07-01'), issue(3, '1928-08-01')])).toEqual({ 1: 1, 2: 1 });
    });

    it('are compared by number while one has no date', () => {
      expect(group([exact(1, 2)], [issue(1, '1928-07-01', '4'), issue(2, null, '4')])).toEqual({ 1: 1, 2: 1 });
      expect(group([exact(1, 2)], [issue(1, '1928-07-01', '4'), issue(2, null, '5')])).toEqual({});
    });

    it('never join two dates through an undated copy of the number they share', () => {
      const positions = [issue(1, '1928-07-01', '4'), issue(2, '1929-07-01', '4'), issue(3, null, '4')];

      expect(group([fuzzy(1, 3, 0.95), fuzzy(2, 3, 0.91)], positions)).toEqual({ 1: 1, 3: 1 });
    });

    it('of two magazines share no dates', () => {
      expect(group([exact(1, 2)], [issue(1, '1928-07-01'), { ...issue(2, '1929-01-01'), seriesId: 8 }])).toEqual({ 1: 1, 2: 1 });
    });
  });
});
