import { describe, expect, it, vi } from 'vitest';

import { StoryGuideCountsMemo } from './story-guide-counts';

const COUNTS = { people: 29, places: 24, terms: 16, ties: 31, summaries: 14 };

describe('StoryGuideCountsMemo', () => {
  it('counts a guide once and answers the rest from memory', async () => {
    const count = vi.fn(() => Promise.resolve(COUNTS));
    const memo = new StoryGuideCountsMemo(count);
    await expect(memo.get('sha-a', 'key-a')).resolves.toEqual(COUNTS);
    await expect(memo.get('sha-a', 'key-a')).resolves.toEqual(COUNTS);
    expect(count).toHaveBeenCalledTimes(1);
  });

  it('counts a replaced guide again, because its hash differs', async () => {
    const count = vi.fn(() => Promise.resolve(COUNTS));
    const memo = new StoryGuideCountsMemo(count);
    await memo.get('sha-old', 'key');
    await memo.get('sha-new', 'key');
    expect(count).toHaveBeenCalledTimes(2);
  });

  it('shares one count between asks that arrive together', async () => {
    let finish: (counts: typeof COUNTS) => void = () => undefined;
    const count = vi.fn(() => new Promise<typeof COUNTS>((resolve) => (finish = resolve)));
    const memo = new StoryGuideCountsMemo(count);
    const asks = Promise.all([memo.get('sha', 'key'), memo.get('sha', 'key'), memo.get('sha', 'key')]);
    finish(COUNTS);
    await expect(asks).resolves.toEqual([COUNTS, COUNTS, COUNTS]);
    expect(count).toHaveBeenCalledTimes(1);
  });

  it('does not remember a guide that could not be counted, whether it was missing or threw', async () => {
    const count = vi
      .fn<() => Promise<typeof COUNTS | null>>()
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error('unreadable'))
      .mockResolvedValue(COUNTS);
    const memo = new StoryGuideCountsMemo(count);
    await expect(memo.get('sha', 'key')).resolves.toBeNull();
    await expect(memo.get('sha', 'key')).resolves.toBeNull();
    await expect(memo.get('sha', 'key')).resolves.toEqual(COUNTS);
    await expect(memo.get('sha', 'key')).resolves.toEqual(COUNTS);
    expect(count).toHaveBeenCalledTimes(3);
  });

  it('forgets the guide asked for least recently once the limit is passed', async () => {
    const count = vi.fn(() => Promise.resolve(COUNTS));
    const memo = new StoryGuideCountsMemo(count, 2);
    await memo.get('a', 'k');
    await memo.get('b', 'k');
    await memo.get('a', 'k');
    await memo.get('c', 'k');
    expect(count).toHaveBeenCalledTimes(3);
    await memo.get('a', 'k');
    expect(count).toHaveBeenCalledTimes(3);
    await memo.get('b', 'k');
    expect(count).toHaveBeenCalledTimes(4);
  });
});
