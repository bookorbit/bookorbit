import { describe, expect, it, vi } from 'vitest';

import { BookChangesService } from '../../common/book-changes/book-changes.service';
import { isCacheableJumpSort, JumpBucketsCache, thinJumpBuckets } from './jump-buckets-cache.service';

const rail = (count: number) => Array.from({ length: count }, (_, index) => ({ key: `b${index}`, label: `b${index}`, index: index * 3 }));

describe('thinJumpBuckets', () => {
  it('keeps a rail that already fits', () => {
    expect(thinJumpBuckets(rail(8), 8)).toEqual(rail(8));
    expect(thinJumpBuckets([], 8)).toEqual([]);
  });

  it('keeps the first and last bucket and an even stride between them', () => {
    const keys = thinJumpBuckets(rail(26), 8).map((bucket) => bucket.key);
    expect(keys).toEqual(['b0', 'b4', 'b8', 'b12', 'b16', 'b20', 'b24', 'b25']);
  });

  it('never returns more than asked', () => {
    for (let count = 9; count <= 120; count++) {
      for (let maxBuckets = 8; maxBuckets <= 64; maxBuckets++) {
        const thinned = thinJumpBuckets(rail(count), maxBuckets);
        expect(thinned.length).toBeLessThanOrEqual(maxBuckets);
        expect(thinned[0]!.key).toBe('b0');
      }
    }
  });
});

describe('isCacheableJumpSort', () => {
  it('caches sorts whose order only moves with an announced book change', () => {
    expect(isCacheableJumpSort([])).toBe(true);
    expect(isCacheableJumpSort([{ field: 'title', dir: 'asc' }])).toBe(true);
    expect(
      isCacheableJumpSort([
        { field: 'readStatus', dir: 'asc' },
        { field: 'rating', dir: 'desc' },
      ]),
    ).toBe(true);
  });

  it('never caches a sort that moves unannounced, in any tier', () => {
    expect(isCacheableJumpSort([{ field: 'lastReadAt', dir: 'desc' }])).toBe(false);
    expect(
      isCacheableJumpSort([
        { field: 'title', dir: 'asc' },
        { field: 'readProgress', dir: 'desc' },
      ]),
    ).toBe(false);
    expect(isCacheableJumpSort([{ field: 'collectionOrder', dir: 'asc' }])).toBe(false);
    expect(isCacheableJumpSort([{ field: 'custom:4', dir: 'asc' } as never])).toBe(false);
  });
});

describe('JumpBucketsCache', () => {
  it('drops every answer on a book change and only the reader on their own change', async () => {
    const changes = new BookChangesService();
    const cache = new JumpBucketsCache(changes);
    cache.onModuleInit();
    const load = vi.fn().mockResolvedValue('rail');

    await cache.get(1, 'k', load);
    await cache.get(2, 'k', load);
    await cache.get(1, 'k', load);
    expect(load).toHaveBeenCalledTimes(2);

    changes.notify({ userId: 1 });
    await cache.get(1, 'k', load);
    await cache.get(2, 'k', load);
    expect(load).toHaveBeenCalledTimes(3);

    changes.notify({ libraryIds: [4] });
    await cache.get(2, 'k', load);
    expect(load).toHaveBeenCalledTimes(4);

    cache.onModuleDestroy();
    changes.notify({ everyone: true });
    await cache.get(2, 'k', load);
    expect(load).toHaveBeenCalledTimes(4);
  });

  it('works without a change feed', async () => {
    const cache = new JumpBucketsCache();
    cache.onModuleInit();
    const load = vi.fn().mockResolvedValue('rail');
    await cache.get(1, 'k', load);
    await cache.get(1, 'k', load);
    expect(load).toHaveBeenCalledTimes(1);
  });
});
