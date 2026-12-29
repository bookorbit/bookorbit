import { CHANNEL_MESSAGE_MAX_ITEMS, ChannelOnlyEvent, NotificationType, isChannelRequestEvent } from '@bookorbit/types';
import type { ChannelEvent, ChannelFacts } from '@bookorbit/types';

import type { DeliveryAudience } from '../../../db/schema';

const MINUTE_MS = 60_000;
const GROUP_WINDOW_MS = 10 * MINUTE_MS;
/** For what fails again and again until somebody looks. */
const REPEATED_FAILURE_WINDOW_MS = 3 * 60 * MINUTE_MS;

const REPEATED_FAILURES: ReadonlySet<ChannelEvent> = new Set([
  NotificationType.ScanFailed,
  NotificationType.MetadataFetchFailed,
  NotificationType.AuthorEnrichmentFailed,
  NotificationType.FileWriteBackFailed,
]);

export function groupWindowMs(event: ChannelEvent): number {
  return REPEATED_FAILURES.has(event) ? REPEATED_FAILURE_WINDOW_MS : GROUP_WINDOW_MS;
}

/** Messages with one key may become one message. */
export function channelGroupKey(event: ChannelEvent, facts: ChannelFacts, audience: DeliveryAudience | null = null): string {
  const parts: (string | number)[] = [event];
  // Moves share their type with renames, and a sentence about both would be wrong.
  if (facts.moved) parts.push('moved');
  if (!isChannelRequestEvent(event) && facts.library !== undefined) parts.push(facts.library?.id ?? 'none');
  // One message is sent, or not, for one reason. What somebody hears as an approver never joins what is their own.
  if (audience) parts.push('permission' in audience ? audience.permission : `library-${audience.libraryId}`);
  return parts.join(':');
}

/** Events whose sentence is made of numbers: joined, they are one thing with larger numbers. The rest stay a list. */
const ADDED_UP: ReadonlySet<ChannelEvent> = new Set([
  ChannelOnlyEvent.BooksAdded,
  NotificationType.ScanCompleted,
  NotificationType.ScanFailed,
  NotificationType.BooksUnavailable,
  NotificationType.BooksRestored,
  NotificationType.MetadataFetchCompleted,
  NotificationType.MetadataFetchFailed,
  NotificationType.AuthorEnrichmentCompleted,
  NotificationType.AuthorEnrichmentFailed,
  NotificationType.BookDockFinalized,
  NotificationType.BookDockFinalizedWithErrors,
  NotificationType.BookDockDigest,
  NotificationType.BookDockDigestNeedsReview,
  NotificationType.BulkRenameCompleted,
  NotificationType.BulkRenameFailed,
  NotificationType.StoryGuidesImported,
  NotificationType.StoryGuidesImportedNeedsReview,
  NotificationType.MigrationCompleted,
]);

const COUNTS = [
  'count',
  'added',
  'updated',
  'missing',
  'removed',
  'done',
  'total',
  'succeeded',
  'failed',
  'skipped',
  'filed',
  'held',
  'attached',
  'choose',
  'waiting',
  'refused',
  'matched',
  'unresolved',
] as const satisfies readonly (keyof ChannelFacts)[];

function addUp(first: ChannelFacts, next: ChannelFacts): ChannelFacts {
  const sum: ChannelFacts = { ...next, ...first };
  for (const field of COUNTS) {
    if (first[field] !== undefined && next[field] !== undefined) sum[field] = first[field] + next[field];
  }
  if (first.books || next.books) sum.books = [...(first.books ?? []), ...(next.books ?? [])].slice(0, CHANNEL_MESSAGE_MAX_ITEMS);
  // One of them may not say how many or which, so neither may both.
  if ((first.count === undefined) !== (next.count === undefined)) {
    delete sum.count;
    delete sum.books;
  }
  // Two pages cannot both be the one it links to.
  if (first.path !== next.path) delete sum.path;
  return sum;
}

/** The facts of a message that takes in a later one. */
export function joinChannelFacts(event: ChannelEvent, facts: readonly ChannelFacts[], later: readonly ChannelFacts[]): ChannelFacts[] {
  const all = [...facts, ...later];
  return ADDED_UP.has(event) && all.length > 0 ? [all.reduce(addUp)] : all.slice(0, CHANNEL_MESSAGE_MAX_ITEMS);
}
