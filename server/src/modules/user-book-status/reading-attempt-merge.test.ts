import { describe, expect, it } from 'vitest';

import { cawpileColumns } from '../../common/utils/cawpile.utils';
import { mergeEarlierRead, type MergeableRead } from './reading-attempt-merge';

const scores = { c: 9, a: 8, w: 9, p: 7, i: 8, l: 8, e: 10 };

function read(overrides: Partial<MergeableRead> = {}): MergeableRead {
  return {
    startedOn: null,
    startInferred: false,
    endedOn: null,
    rating: null,
    ratingExact: null,
    externalProvider: null,
    externalId: null,
    ...cawpileColumns(null),
    ...overrides,
  };
}

describe('mergeEarlierRead', () => {
  it('starts with the earlier read and ends with the later one', () => {
    const change = mergeEarlierRead(
      read({ startedOn: '2026-11-01', endedOn: '2026-11-04' }),
      read({ startedOn: '2026-09-30', endedOn: '2026-11-02' }),
    );

    expect(change).toEqual({ startedOn: '2026-09-30', startInferred: false, endedOn: '2026-11-04' });
  });

  it('keeps the later end when the earlier read ended last', () => {
    const change = mergeEarlierRead(
      read({ startedOn: '2026-11-01', endedOn: '2026-11-02' }),
      read({ startedOn: '2026-09-30', endedOn: '2026-11-05' }),
    );

    expect(change.endedOn).toBe('2026-11-05');
  });

  it('leaves a read in progress, or one with no recorded end, without an end', () => {
    const change = mergeEarlierRead(read({ startedOn: '2026-11-03' }), read({ startedOn: '2026-09-30', endedOn: '2026-11-02' }));

    expect(change).toMatchObject({ startedOn: '2026-09-30', endedOn: null });
  });

  it('takes the only start or end that is known', () => {
    expect(mergeEarlierRead(read({ startedOn: '2026-11-03', endedOn: '2026-11-04' }), read())).toMatchObject({
      startedOn: '2026-11-03',
      endedOn: '2026-11-04',
    });
    expect(mergeEarlierRead(read({ endedOn: '2026-11-04' }), read({ startedOn: '2026-11-01' }))).toMatchObject({
      startedOn: '2026-11-01',
      endedOn: '2026-11-04',
    });
    expect(mergeEarlierRead(read(), read())).toEqual({ startedOn: null, startInferred: false, endedOn: null });
  });

  it.each([
    ['the earlier start, when that was inferred', '2026-09-30', true, '2026-11-01', false, true],
    ['the earlier start, when that was stated', '2026-09-30', false, '2026-11-01', true, false],
    ['a shared day that only one of them inferred', '2026-11-01', true, '2026-11-01', false, false],
    ['a shared day that both inferred', '2026-11-01', true, '2026-11-01', true, true],
  ])('marks the start as inferred only when nobody stated it: %s', (_label, earlierStart, earlierInferred, laterStart, laterInferred, expected) => {
    const change = mergeEarlierRead(
      read({ startedOn: laterStart, startInferred: laterInferred }),
      read({ startedOn: earlierStart, startInferred: earlierInferred }),
    );

    expect(change.startInferred).toBe(expected);
  });

  it('takes the stars of the earlier read, half stars and CAWPILE scores included, only when it has none', () => {
    const rated = read({ rating: 5, ratingExact: 4.5, ...cawpileColumns({ variant: 'fiction', scores }) });

    expect(mergeEarlierRead(read(), rated)).toMatchObject({ rating: 5, ratingExact: 4.5, cawpileVariant: 'fiction', cawpileC: 9, cawpileE: 10 });
    expect(mergeEarlierRead(read({ rating: 2 }), rated)).not.toHaveProperty('rating');
    expect(mergeEarlierRead(read({ rating: 2 }), rated)).not.toHaveProperty('cawpileVariant');
  });

  it('does not clear scores when the earlier read had stars but no scores', () => {
    expect(mergeEarlierRead(read(), read({ rating: 4 }))).toEqual({
      startedOn: null,
      startInferred: false,
      endedOn: null,
      rating: 4,
      ratingExact: null,
    });
  });

  it('takes over the Hardcover read of the earlier one only when it owns none', () => {
    const linked = read({ externalProvider: 'hardcover', externalId: '77' });

    expect(mergeEarlierRead(read(), linked)).toMatchObject({ externalProvider: 'hardcover', externalId: '77' });
    expect(mergeEarlierRead(read({ externalProvider: 'hardcover', externalId: '88' }), linked)).not.toHaveProperty('externalId');
  });
});
