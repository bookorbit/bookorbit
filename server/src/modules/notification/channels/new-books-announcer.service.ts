import { BeforeApplicationShutdown, Inject, Injectable, Logger } from '@nestjs/common';
import { CHANNEL_MESSAGE_MAX_ITEMS, ChannelOnlyEvent, type ChannelFactLibrary } from '@bookorbit/types';

import { queryFailureReason } from '../../../common/utils/db-error.utils';
import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { withDeadline } from '../../../common/utils/with-deadline.utils';
import { CHANNEL_CLOCK, type ChannelClock } from './channel-clock';
import { ChannelDispatcher, type ChannelAnnouncement } from './channel-dispatcher.service';
import { NewBooksRepository } from './new-books.repository';

const MINUTE_MS = 60_000;
export const QUIET_MS = MINUTE_MS;
export const LONGEST_MS = 10 * MINUTE_MS;
/** How long it is remembered who was told that the book they asked for is there, and longer while that book waits to be announced. */
export const ARRIVED_MS = 15 * MINUTE_MS;
/** Beyond this, books are only counted. */
export const MAX_KNOWN_BOOKS = 20_000;
const SHUTDOWN_WAIT_MS = 5_000;

/** The books that came into one library since its last message. */
interface Batch {
  bookIds: Set<number>;
  /** Those there was no room for. */
  uncertain: number;
  lastAt: number;
  /** When it could have been closed for the first time, which is never while a scan runs. */
  closableAt: number | null;
  timer: NodeJS.Timeout | null;
  /** It could not be announced before, and is given up the second time. */
  hasFailed: boolean;
}

/** How many are left without some of them, and the first of those. */
interface Left {
  left: number;
  first: number[];
}

/**
 * Tells channels about new books: one message for all that came in a row, however they came. What
 * is waiting is kept in memory by the server that added the books, so no book is announced by two.
 */
@Injectable()
export class NewBooksAnnouncer implements BeforeApplicationShutdown {
  private readonly logger = new Logger(NewBooksAnnouncer.name);
  private readonly batches = new Map<number, Batch>();
  /** Those that are being announced. */
  private readonly closing = new Map<Batch, Promise<void>>();
  /** Scans that run, by library, and since when there is one. */
  private readonly scans = new Map<number, { running: number; since: number }>();
  /** Who was told that this book, which they had asked for, is there. The oldest first. */
  private readonly arrived = new Map<number, { userIds: Set<number>; at: number }>();
  private stopping = false;

  constructor(
    private readonly books: NewBooksRepository,
    private readonly dispatcher: ChannelDispatcher,
    @Inject(CHANNEL_CLOCK) private readonly now: ChannelClock,
  ) {}

  /** For books that were not there before in any form. Called for every book of a scan, so it only takes a note. */
  record(libraryId: number, bookIds: readonly number[]): void {
    if (bookIds.length === 0) return;
    const batch = this.batches.get(libraryId) ?? { bookIds: new Set(), uncertain: 0, lastAt: 0, closableAt: null, timer: null, hasFailed: false };
    this.batches.set(libraryId, batch);
    for (const id of bookIds) {
      if (batch.bookIds.size < MAX_KNOWN_BOOKS) batch.bookIds.add(id);
      else if (!batch.bookIds.has(id)) batch.uncertain += 1;
    }
    batch.lastAt = this.now().getTime();
    if (!this.scans.has(libraryId)) this.schedule(libraryId, batch);
  }

  /** Until it ends, everything that comes into this library is one message. */
  scanStarted(libraryId: number): void {
    const scan = this.scans.get(libraryId) ?? { running: 0, since: this.now().getTime() };
    scan.running += 1;
    this.scans.set(libraryId, scan);
  }

  /** However it ended. The next one often follows at once, so the message still waits for a quiet moment. */
  scanEnded(libraryId: number): void {
    const scan = this.scans.get(libraryId);
    if (scan && --scan.running > 0) return;
    this.scans.delete(libraryId);
    const batch = this.batches.get(libraryId);
    if (!batch) return;
    batch.lastAt = this.now().getTime();
    // A long scan does not use up the ten minutes of what came before it. It counts as one, so that scans without an end do.
    if (scan && batch.closableAt !== null) batch.closableAt += Math.max(0, batch.lastAt - scan.since - QUIET_MS);
    this.schedule(libraryId, batch);
  }

  /** These readers hear of the book as the one they asked for. */
  requestArrived(bookId: number, userIds: readonly number[]): void {
    const at = this.now().getTime();
    for (const [id, arrival] of this.arrived) {
      if (arrival.at + ARRIVED_MS > at) break;
      if (!this.isWaiting(id)) this.arrived.delete(id);
    }
    const known = this.arrived.get(bookId)?.userIds ?? [];
    this.arrived.delete(bookId);
    this.arrived.set(bookId, { userIds: new Set([...known, ...userIds]), at });
  }

  /** Says what there is to say without waiting for a quiet moment. */
  async flush(): Promise<void> {
    for (const libraryId of [...this.batches.keys()]) this.close(libraryId);
    await Promise.all(this.closing.values());
  }

  /** Before the dispatcher stops, which puts what it was told into the queues first. */
  async beforeApplicationShutdown(): Promise<void> {
    this.stopping = true;
    await withDeadline(this.flush(), AbortSignal.timeout(SHUTDOWN_WAIT_MS)).catch(() => undefined);
    if (this.closing.size === 0) return;
    const lost = [...this.closing.keys()].reduce((sum, batch) => sum + sizeOf(batch), 0);
    this.logger.warn(
      `[notification_channels.new_books] [fail] lost=${lost} libraries=${this.closing.size} - the server stopped before these books were announced`,
    );
    this.closing.clear();
  }

  private schedule(libraryId: number, batch: Batch): void {
    batch.closableAt ??= this.now().getTime();
    if (batch.timer) return;
    batch.timer = setTimeout(() => this.closeWhenDue(libraryId, batch), Math.max(0, dueAt(batch) - this.now().getTime()));
    batch.timer.unref();
  }

  private closeWhenDue(libraryId: number, batch: Batch): void {
    batch.timer = null;
    // The end of the scan looks again.
    if (this.scans.has(libraryId)) return;
    if (dueAt(batch) > this.now().getTime()) this.schedule(libraryId, batch);
    else this.close(libraryId);
  }

  private close(libraryId: number): void {
    const batch = this.batches.get(libraryId);
    if (!batch) return;
    this.batches.delete(libraryId);
    if (batch.timer) clearTimeout(batch.timer);
    this.closing.set(batch, this.announce(libraryId, batch));
  }

  private async announce(libraryId: number, batch: Batch): Promise<void> {
    const startedAt = Date.now();
    try {
      if (!(await this.dispatcher.hearsOfNewBooks())) return;
      const announcements = await this.compose(libraryId, batch);
      // The server stopped waiting for this, and said that it is lost.
      if (!this.closing.has(batch)) return;
      for (const announcement of announcements) {
        this.dispatcher.dispatch(announcement);
        this.logger.log(
          `[notification_channels.new_books] [end] libraryId=${announcement.facts.library?.id} count=${announcement.facts.count} durationMs=${Date.now() - startedAt} - new books announced`,
        );
      }
    } catch (error) {
      if (!this.closing.has(batch)) return;
      const reason = queryFailureReason(error) ?? (error instanceof Error ? error.message : String(error));
      const line = `[notification_channels.new_books] [fail] libraryId=${libraryId} count=${sizeOf(batch)} durationMs=${Date.now() - startedAt} errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(reason)}"`;
      if (batch.hasFailed || this.stopping) {
        this.logger.error(`${line} - new books could not be announced`);
      } else {
        this.logger.warn(`${line} - new books could not be announced, which is tried again in a minute`);
        this.putBack(libraryId, batch);
      }
    } finally {
      this.closing.delete(batch);
    }
  }

  /** Together with what came meanwhile. */
  private putBack(libraryId: number, { bookIds, uncertain }: Batch): void {
    this.record(libraryId, [...bookIds]);
    const batch = this.batches.get(libraryId)!;
    batch.uncertain += uncertain;
    batch.hasFailed = true;
  }

  /** One for each library the books are in by now, which is another one for those that were moved on. */
  private async compose(cameTo: number, batch: Batch) {
    // Some were merged, deleted, or taken back by the filing that brought them.
    const present = await this.books.findPresent([...batch.bookIds]);
    const byLibrary = new Map<number, { library: ChannelFactLibrary; bookIds: number[] }>();
    for (const { id, library } of present) {
      const group = byLibrary.get(library.id) ?? { library, bookIds: [] };
      group.bookIds.push(id);
      byLibrary.set(library.id, group);
    }
    const groups = [...byLibrary.values()].map(({ library, bookIds }) => ({
      library,
      all: { left: bookIds.length, first: bookIds.slice(0, CHANNEL_MESSAGE_MAX_ITEMS) },
      uncertain: library.id === cameTo ? batch.uncertain : 0,
      without: this.withoutArrived(bookIds),
    }));
    const named = groups.flatMap(({ all, without }) => [all, ...without.values()].flatMap(({ first }) => first));
    const names = await this.books.findNames([...new Set(named)]);

    return groups.map(({ library, all, uncertain, without }) => {
      const factsOf = ({ left, first }: Left) => ({ library, count: left + uncertain, books: first.flatMap((id) => names.get(id) ?? []) });
      return {
        event: ChannelOnlyEvent.BooksAdded,
        facts: factsOf(all),
        scope: { kind: 'library', libraryId: library.id },
        actionUrl: `/library/${library.id}`,
        withoutRequested: new Map([...without].map(([userId, rest]) => [userId, rest.left + uncertain > 0 ? factsOf(rest) : null])),
      } satisfies ChannelAnnouncement;
    });
  }

  /** What is left without the requested books: for each reader without their own, and under null without all of them. */
  private withoutArrived(present: readonly number[]): Map<number | null, Left> {
    const arrived = new Map<number | null, Set<number>>();
    for (const bookId of present) {
      const userIds = this.arrived.get(bookId)?.userIds;
      for (const userId of userIds ? [null, ...userIds] : []) arrived.set(userId, (arrived.get(userId) ?? new Set()).add(bookId));
    }
    return new Map(
      [...arrived].map(([userId, bookIds]) => {
        const first: number[] = [];
        for (let index = 0; index < present.length && first.length < CHANNEL_MESSAGE_MAX_ITEMS; index += 1) {
          if (!bookIds.has(present[index])) first.push(present[index]);
        }
        return [userId, { left: present.length - bookIds.size, first }];
      }),
    );
  }

  private isWaiting(bookId: number): boolean {
    return [...this.batches.values(), ...this.closing.keys()].some(({ bookIds }) => bookIds.has(bookId));
  }
}

const sizeOf = ({ bookIds, uncertain }: Batch): number => bookIds.size + uncertain;

const dueAt = ({ lastAt, closableAt }: Batch): number => Math.min(lastAt + QUIET_MS, (closableAt ?? lastAt) + LONGEST_MS);
