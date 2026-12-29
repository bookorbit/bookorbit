import { describe, expect, it } from 'vitest';
import {
  CAWPILE_SCORE_MAX,
  CAWPILE_SCORE_MIN,
  CAWPILE_SLOTS,
  cawpileScore,
  cawpileStars,
  isCawpileVariant,
  isCompleteCawpileScores,
  type CawpileScores,
} from '@bookorbit/types';

function scoresWithSum(sum: number): CawpileScores {
  const base = Math.floor(sum / CAWPILE_SLOTS.length);
  const extra = sum % CAWPILE_SLOTS.length;
  return Object.fromEntries(CAWPILE_SLOTS.map((slot, index) => [slot, base + (index < extra ? 1 : 0)])) as CawpileScores;
}

function uniform(value: number): CawpileScores {
  return Object.fromEntries(CAWPILE_SLOTS.map((slot) => [slot, value])) as CawpileScores;
}

const SUMS = Array.from({ length: 64 }, (_, index) => index + 7);

describe('cawpileScore', () => {
  it('averages the seven scores to one decimal', () => {
    expect(cawpileScore({ c: 9, a: 8, w: 9, p: 7, i: 8, l: 8, e: 10 })).toBe(8.4);
    expect(cawpileScore(uniform(1))).toBe(1);
    expect(cawpileScore(uniform(10))).toBe(10);
  });

  it('lands on the exact tenth for every possible sum, with no float drift', () => {
    for (const sum of SUMS) {
      const tenths = Math.floor((20 * sum + 7) / 14);
      expect(cawpileScore(scoresWithSum(sum))).toBe(tenths / 10);
    }
  });

  it('never meets a tie at .5, since seven whole numbers average to some n/7', () => {
    for (const sum of SUMS) {
      expect((20 * sum) % 14).not.toBe(7);
    }
  });

  it('matches the mock sheet average for every possible sum', () => {
    const mockAverage = (sum: number) => Math.round((sum / 7) * 10) / 10;
    for (const sum of SUMS) expect(cawpileScore(scoresWithSum(sum))).toBe(mockAverage(sum));
  });
});

describe('cawpileStars', () => {
  it.each([
    [7, 1, 0.5],
    [10, 1.4, 0.5],
    [11, 1.6, 1],
    [17, 2.4, 1],
    [18, 2.6, 1.5],
    [35, 5, 2.5],
    [45, 6.4, 3],
    [46, 6.6, 3.5],
    [49, 7, 3.5],
    [59, 8.4, 4],
    [60, 8.6, 4.5],
    [63, 9, 4.5],
    [66, 9.4, 4.5],
    [67, 9.6, 5],
    [70, 10, 5],
  ])('sum %i scores %d and gives %d stars', (sum, score, stars) => {
    expect(cawpileScore(scoresWithSum(sum))).toBe(score);
    expect(cawpileStars(score)).toBe(stars);
  });

  it('rounds a score no sum can reach at .5 up', () => {
    expect(cawpileStars(8.5)).toBe(4.5);
    expect(cawpileStars(9.5)).toBe(5);
  });

  it('compares in tenths, so float drift just under a half still counts as the half', () => {
    expect(cawpileStars(1.5 - 1e-12)).toBe(1);
    expect(cawpileStars(8.5 - 1e-12)).toBe(4.5);
    expect(cawpileStars(9.5 - 1e-12)).toBe(5);
  });

  it('keeps out-of-range scores between half a star and five', () => {
    expect(cawpileStars(0)).toBe(0.5);
    expect(cawpileStars(12)).toBe(5);
  });

  it('halves the whole-number score for every possible sum', () => {
    for (const sum of SUMS) {
      const score = cawpileScore(scoresWithSum(sum));
      expect(cawpileStars(score)).toBe(Math.round(sum / 7) / 2);
    }
  });
});

describe('isCompleteCawpileScores', () => {
  it('accepts seven whole numbers in range', () => {
    expect(isCompleteCawpileScores(uniform(CAWPILE_SCORE_MIN))).toBe(true);
    expect(isCompleteCawpileScores(uniform(CAWPILE_SCORE_MAX))).toBe(true);
    expect(isCompleteCawpileScores({ c: 9, a: 8, w: 9, p: 7, i: 8, l: 8, e: 10 })).toBe(true);
  });

  it('rejects a missing slot', () => {
    const six: Partial<CawpileScores> = uniform(5);
    delete six.e;
    expect(isCompleteCawpileScores(six)).toBe(false);
  });

  it('rejects a slot left unset', () => {
    expect(isCompleteCawpileScores({ ...uniform(5), p: null })).toBe(false);
    expect(isCompleteCawpileScores({ ...uniform(5), p: undefined })).toBe(false);
  });

  it.each([0, 11, 5.5, Number.NaN, Number.POSITIVE_INFINITY, '5'])('rejects %s as a score', (value) => {
    expect(isCompleteCawpileScores({ ...uniform(5), w: value })).toBe(false);
  });

  it('rejects an extra key', () => {
    expect(isCompleteCawpileScores({ ...uniform(5), x: 5 })).toBe(false);
  });

  it('rejects anything that is not a plain record', () => {
    expect(isCompleteCawpileScores(null)).toBe(false);
    expect(isCompleteCawpileScores(undefined)).toBe(false);
    expect(isCompleteCawpileScores('5555555')).toBe(false);
    expect(isCompleteCawpileScores([5, 5, 5, 5, 5, 5, 5])).toBe(false);
  });
});

describe('isCawpileVariant', () => {
  it('knows fiction and nonfiction only', () => {
    expect(isCawpileVariant('fiction')).toBe(true);
    expect(isCawpileVariant('nonfiction')).toBe(true);
    expect(isCawpileVariant('non-fiction')).toBe(false);
    expect(isCawpileVariant(null)).toBe(false);
  });
});
