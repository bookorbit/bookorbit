import { describe, expect, it } from 'vitest';

import { parseSpineIndexFromCfi, rescaleProgressPercentage } from './fanfic-cfi.utils';

describe('parseSpineIndexFromCfi', () => {
  it('parses a standard text CFI spine step', () => {
    expect(parseSpineIndexFromCfi('epubcfi(/6/14!/4/2/1:0)')).toBe(6);
  });

  it('returns null for missing or invalid CFI', () => {
    expect(parseSpineIndexFromCfi(null)).toBeNull();
    expect(parseSpineIndexFromCfi('not-a-cfi')).toBeNull();
    expect(parseSpineIndexFromCfi('epubcfi(/6/13!/4)')).toBeNull();
  });
});

describe('rescaleProgressPercentage', () => {
  it('resumes at the same chapter after an append', () => {
    expect(
      rescaleProgressPercentage({
        oldPercentage: 45,
        spineIndex: 4,
        oldChapterCount: 10,
        newChapterCount: 12,
      }),
    ).toBeCloseTo((4.5 / 12) * 100, 5);
  });

  it('falls back to chapter-count ratio without a spine index', () => {
    expect(
      rescaleProgressPercentage({
        oldPercentage: 90,
        spineIndex: null,
        oldChapterCount: 10,
        newChapterCount: 12,
      }),
    ).toBeCloseTo(75, 5);
  });
});
