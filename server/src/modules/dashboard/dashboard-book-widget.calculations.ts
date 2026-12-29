import { createHash } from 'node:crypto';
import { getBookMediaKind } from '@bookorbit/types';

/** A page of prose at an ordinary reading speed, for a reader with no sessions to measure. */
const DEFAULT_SECONDS_PER_PAGE = 90;
const FASTEST_SECONDS_PER_PAGE = 20;
const SLOWEST_SECONDS_PER_PAGE = 360;

/** The reader's own pace when it is believable: a book left open overnight would otherwise set it. */
export function resolveSecondsPerPage(measured: number | null): number {
  if (measured === null || !Number.isFinite(measured)) return DEFAULT_SECONDS_PER_PAGE;
  if (measured < FASTEST_SECONDS_PER_PAGE || measured > SLOWEST_SECONDS_PER_PAGE) return DEFAULT_SECONDS_PER_PAGE;
  return measured;
}

export interface BookLength {
  fileFormat: string | null;
  pageCount: number | null;
  durationSeconds: number | null;
}

/** How long a whole book takes: an audiobook its own length, prose its pages at `secondsPerPage`. Comics say nothing. */
export function estimateBookSeconds(book: BookLength, secondsPerPage: number): number | null {
  switch (getBookMediaKind(book.fileFormat)) {
    case 'audiobook':
      return book.durationSeconds && book.durationSeconds > 0 ? book.durationSeconds : null;
    case 'ebook':
      return book.pageCount && book.pageCount > 0 ? Math.round(book.pageCount * secondsPerPage) : null;
    default:
      return null;
  }
}

/** The same order for one seed, a different one for the next, whatever order the items arrive in. */
export function seededOrder<T>(items: readonly T[], seed: string, keyOf: (item: T) => string | number): T[] {
  return items
    .map((item) => ({
      item,
      rank: createHash('md5')
        .update(`${keyOf(item)}:${seed}`)
        .digest('hex'),
    }))
    .sort((a, b) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0))
    .map(({ item }) => item);
}

/** The first `limit` items whose work is not in `taken`, which gains the works returned. */
export function takeNewWorks<T extends { workKey: string }>(items: readonly T[], taken: Set<string>, limit: number): T[] {
  const picked: T[] = [];
  for (const item of items) {
    if (picked.length >= limit) break;
    if (taken.has(item.workKey)) continue;
    taken.add(item.workKey);
    picked.push(item);
  }
  return picked;
}

/**
 * The stretch of a series to draw: at most `size` slots with the current one in view, two before it
 * where the series allows, so what was just read and what comes next both show.
 */
export function seriesWindow<T>(slots: readonly T[], isCurrent: (slot: T) => boolean, size: number): T[] {
  if (slots.length <= size) return [...slots];
  const current = slots.findIndex(isCurrent);
  const start = Math.min(Math.max(0, (current === -1 ? 0 : current) - 2), slots.length - size);
  return slots.slice(start, start + size);
}
