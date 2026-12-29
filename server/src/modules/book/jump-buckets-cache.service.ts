import { Injectable, Optional, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';

import { isCustomSortField, type JumpBucket, type SortSpec } from '@bookorbit/types';

import { BookChangesService } from '../../common/book-changes/book-changes.service';
import { StatsCache } from '../../common/cache/stats-cache';

const JUMP_BUCKETS_CACHE_TTL_MS = 300_000;
const JUMP_BUCKETS_CACHE_MAX_ENTRIES = 500;

/**
 * Sort tiers whose order moves without a book change being announced: reading progress and the last
 * read moment change on every sync, custom values and collection order are written outside it. A rail
 * sorted by any of them is always computed.
 */
const UNANNOUNCED_SORT_FIELDS: ReadonlySet<string> = new Set(['lastReadAt', 'readProgress', 'collectionOrder', 'startedAt', 'finishedAt']);

export function isCacheableJumpSort(sort: readonly SortSpec[]): boolean {
  return sort.every(({ field }) => !isCustomSortField(field) && !UNANNOUNCED_SORT_FIELDS.has(field));
}

/**
 * A letter or category rail thinned to `maxBuckets`, exactly as the SQL thins it: the first and last
 * bucket always, the rest at an even stride. `buckets` is the whole rail in listing order.
 */
export function thinJumpBuckets(buckets: readonly JumpBucket[], maxBuckets: number): JumpBucket[] {
  const count = buckets.length;
  if (count <= maxBuckets) return [...buckets];
  const stride = Math.max(Math.ceil((count - 1) / Math.max(maxBuckets - 1, 1)), 1);
  return buckets
    .filter((_, position) => {
      const ordinal = position + 1;
      return ordinal === 1 || ordinal === count || (ordinal - 1) % stride === 0;
    })
    .slice(0, maxBuckets);
}

/**
 * Jump-rail answers per reader and listing, for five minutes. A letter or category rail is cached
 * whole and thinned to the rail's height on the way out, so a window resize or a return to the same
 * listing costs no query. Any book change drops every answer; a reader's own change drops theirs.
 */
@Injectable()
export class JumpBucketsCache implements OnModuleInit, OnModuleDestroy {
  private readonly cache = new StatsCache({ ttlMs: JUMP_BUCKETS_CACHE_TTL_MS, maxEntries: JUMP_BUCKETS_CACHE_MAX_ENTRIES });
  private stopListening: (() => void) | null = null;

  constructor(@Optional() private readonly bookChanges?: BookChangesService) {}

  onModuleInit(): void {
    this.stopListening =
      this.bookChanges?.listen((change) => {
        if ('userId' in change) this.cache.clearForScope(String(change.userId));
        else this.cache.clear();
      }) ?? null;
  }

  onModuleDestroy(): void {
    this.stopListening?.();
    this.stopListening = null;
  }

  get<T>(userId: number, key: string, load: () => Promise<T>): Promise<T> {
    return this.cache.get(String(userId), key, load);
  }
}
