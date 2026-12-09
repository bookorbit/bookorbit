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
    [15, 2.1, 1],
    [16, 2.3, 2],
    [31, 4.4, 2],
    [32, 4.6, 3],
    [48, 6.9, 3],
    [49, 7, 4],
    [62, 8.9, 4],
    [63, 9, 5],
    [7, 1, 1],
    [70, 10, 5],
  ])('sum %i scores %d and gives %i stars', (sum, score, stars) => {
    expect(cawpileScore(scoresWithSum(sum))).toBe(score);
    expect(cawpileStars(score)).toBe(stars);
  });

  it('puts the band edges no sum can reach on the lower side', () => {
    expect(cawpileStars(2.2)).toBe(1);
    expect(cawpileStars(4.5)).toBe(2);
  });

  it('compares in tenths, so float drift just under a band edge still counts as the edge', () => {
    expect(cawpileStars(2.3 - 1e-12)).toBe(2);
    expect(cawpileStars(4.6 - 1e-12)).toBe(3);
    expect(cawpileStars(7 - 1e-12)).toBe(4);
    expect(cawpileStars(9 - 1e-12)).toBe(5);
  });

  it('agrees with the mock sheet bands for every possible sum', () => {
    const mockStars = (x: number) => (x >= 9 ? 5 : x >= 7 ? 4 : x >= 4.6 ? 3 : x >= 2.3 ? 2 : 1);
    for (const sum of SUMS) {
      const score = cawpileScore(scoresWithSum(sum));
      expect(cawpileStars(score)).toBe(mockStars(score));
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
