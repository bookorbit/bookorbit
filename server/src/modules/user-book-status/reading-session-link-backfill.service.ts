import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';

import { APP_SETTING_KEYS } from '../../common/constants/app-settings.constants';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { AppSettingsService } from '../app-settings/app-settings.service';
import { ReadingAttemptRepository } from './reading-attempt.repository';

const EVENT = 'reading_attempt.session_link_backfill';
const BATCH_SIZE = 200;
const PROGRESS_EVERY_BATCHES = 25;
const SHUTDOWN_WAIT_MS = 5_000;

export type SessionLinkBackfillCounts = { books: number; sessions: number; starts: number; failed: number };

/**
 * Repairs the finished reads that were created after their sessions had been stored, before such a
 * read took them (#2656): a book first reported as already finished, for one, by a KOReader device
 * connecting for the first time. Each read takes the unlinked sessions its dates cover, and one with
 * no start gets the day of its earliest session.
 *
 * Only sessions with no read are touched and only empty starts are filled, so a pass can run again
 * safely. A flag records a finished pass. A book that fails is logged and skipped, and leaves the
 * flag unset so the next boot tries again; so does a pass cut short by the server stopping.
 */
@Injectable()
export class ReadingSessionLinkBackfillService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(ReadingSessionLinkBackfillService.name);
  private running: Promise<SessionLinkBackfillCounts | null> | null = null;
  private stopRequested = false;

  constructor(
    private readonly repository: ReadingAttemptRepository,
    private readonly appSettings: AppSettingsService,
  ) {}

  onApplicationBootstrap(): void {
    // Startup must not wait on a pass over every user's reading history.
    void this.runOnce();
  }

  /** Lets the pass finish the book it is on, so that book's transaction is not cut off. */
  async onModuleDestroy(): Promise<void> {
    this.stopRequested = true;
    if (!this.running) return;
    await Promise.race([this.running, new Promise((resolve) => setTimeout(resolve, SHUTDOWN_WAIT_MS).unref())]);
  }

  /** Runs the pass unless an earlier boot finished it; a call during a pass joins that pass. */
  runOnce(): Promise<SessionLinkBackfillCounts | null> {
    this.running ??= this.run().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async run(): Promise<SessionLinkBackfillCounts | null> {
    const startedAt = Date.now();
    try {
      if (await this.appSettings.getValue(APP_SETTING_KEYS.READING_SESSIONS_LINKED_TO_READS)) return null;
      this.logger.log(`[${EVENT}] [start] batchSize=${BATCH_SIZE} - filing stored sessions under the finished reads they belong to`);
      const { counts, stopped } = await this.pass(startedAt);
      const outcome = stopped ? 'stopped' : counts.failed > 0 ? 'incomplete' : 'done';
      if (outcome === 'done') await this.appSettings.setValue(APP_SETTING_KEYS.READING_SESSIONS_LINKED_TO_READS, new Date().toISOString());
      const message =
        outcome === 'done'
          ? 'sessions filed under their reads'
          : outcome === 'stopped'
            ? 'server stopping; the next boot carries on'
            : 'some books failed; the next boot tries again';
      this.logger.log(`[${EVENT}] [end] durationMs=${Date.now() - startedAt} outcome=${outcome} ${this.describe(counts)} - ${message}`);
      return outcome === 'done' ? counts : null;
    } catch (err) {
      const errorClass = err instanceof Error ? err.name : 'Error';
      const errorMessage = sanitizeLogValue(err instanceof Error ? err.message : String(err));
      this.logger.warn(
        `[${EVENT}] [fail] durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${errorMessage}" - session link backfill failed; the next boot tries again`,
      );
      return null;
    }
  }

  private async pass(startedAt: number): Promise<{ counts: SessionLinkBackfillCounts; stopped: boolean }> {
    const counts: SessionLinkBackfillCounts = { books: 0, sessions: 0, starts: 0, failed: 0 };
    let after = { userId: 0, bookId: 0 };
    for (let batches = 1; ; batches++) {
      if (this.stopRequested) return { counts, stopped: true };
      const batch = await this.repository.findSessionLinkCandidates(after, BATCH_SIZE);
      if (batch.length === 0) return { counts, stopped: false };
      after = batch[batch.length - 1]!;

      const failedBefore = counts.failed;
      for (const book of batch) {
        if (this.stopRequested) return { counts, stopped: true };
        await this.repairBook(book, counts);
      }
      // Every book failing means the database itself is the problem, not the books.
      if (counts.failed - failedBefore === batch.length) throw new Error(`every book in a batch of ${batch.length} failed`);
      if (batches % PROGRESS_EVERY_BATCHES === 0) {
        this.logger.log(
          `[${EVENT}_batch] [end] batches=${batches} lastUserId=${after.userId} lastBookId=${after.bookId} durationMs=${Date.now() - startedAt} ${this.describe(counts)} - still filing sessions`,
        );
      }
    }
  }

  private async repairBook(book: { userId: number; bookId: number; timeZone: string }, counts: SessionLinkBackfillCounts): Promise<void> {
    const { userId, bookId, timeZone } = book;
    try {
      const { sessions, starts } = await this.repository.bookTransaction(userId, bookId, async (tx) => {
        const linked = await this.repository.linkSessionsToFinishedReads(tx, userId, bookId, timeZone);
        const inferred = await this.repository.inferStarts(tx, userId, bookId, linked.reads, timeZone);
        await this.repository.projectInferredStart(tx, userId, bookId, inferred);
        return { sessions: linked.sessions, starts: inferred.length };
      });
      if (sessions === 0) return;
      counts.books++;
      counts.sessions += sessions;
      counts.starts += starts;
    } catch (err) {
      counts.failed++;
      const errorClass = err instanceof Error ? err.name : 'Error';
      const errorMessage = sanitizeLogValue(err instanceof Error ? err.message : String(err));
      this.logger.warn(
        `[${EVENT}_book] [fail] userId=${userId} bookId=${bookId} errorClass=${errorClass} error="${errorMessage}" - book left as it was`,
      );
    }
  }

  private describe(counts: SessionLinkBackfillCounts): string {
    return `books=${counts.books} sessions=${counts.sessions} starts=${counts.starts} failed=${counts.failed}`;
  }
}
