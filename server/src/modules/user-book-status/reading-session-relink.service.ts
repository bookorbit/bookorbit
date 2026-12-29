import { Injectable } from '@nestjs/common';

import { toDateKeyInTimeZone } from '../../common/utils/timezone.utils';
import { ReadingAttemptEventsService } from './reading-attempt-events.service';
import { ReadingAttemptRepository, type AttemptTransaction } from './reading-attempt.repository';

/** A session its reader added, changed or deleted. `before` is null for a new one, `after` for one that is gone. */
export interface ReaderChangedSession {
  id: number;
  sessionId: string;
  attemptId: number | null;
  before: { startedAt: Date; endedAt: Date } | null;
  after: { startedAt: Date; endedAt: Date } | null;
}

/**
 * Keeps a book's reads in step when its reader adds, changes or deletes sessions. A session joins the
 * read its date belongs to, leaving the one it had when it moves to another day, and a start that was
 * taken from reading activity is worked out again. A stated start never moves, and no read is opened,
 * finished or removed.
 */
@Injectable()
export class ReadingSessionRelinkService {
  constructor(
    private readonly repo: ReadingAttemptRepository,
    private readonly events: ReadingAttemptEventsService,
  ) {}

  /** Runs the change under the book's read lock, the first one a device upload takes too. */
  async recordChange(
    scope: { userId: number; bookId: number; timeZone: string },
    persist: (tx: AttemptTransaction) => Promise<ReaderChangedSession[]>,
  ): Promise<void> {
    const { userId, bookId } = scope;
    const changed = await this.repo.bookTransaction(userId, bookId, async (tx) => {
      const sessions = await persist(tx);
      await this.relink(tx, scope, sessions);
      return sessions.length > 0;
    });
    if (changed) this.events.notifyChanged(userId);
  }

  private async relink(
    tx: AttemptTransaction,
    { userId, bookId, timeZone }: { userId: number; bookId: number; timeZone: string },
    sessions: ReaderChangedSession[],
  ): Promise<void> {
    const day = (at: Date) => toDateKeyInTimeZone(at, timeZone);
    const added = sessions.some((session) => session.before === null) ? await this.repo.findActive(tx, userId, bookId) : null;
    const relinked = sessions.filter(
      ({ before, after }) => !before || !after || day(before.startedAt) !== day(after.startedAt) || day(before.endedAt) !== day(after.endedAt),
    );
    if (relinked.length === 0) return;

    const inferred = await this.repo.findInferredStarts(tx, userId, bookId);
    // A read is opened by a session stored before it, which joins it only once the read is finished.
    const openedBy = ({ startedAt, endedAt }: { startedAt: Date; endedAt: Date }) =>
      inferred.find((read) => day(startedAt) <= read.startedOn && read.startedOn <= day(endedAt))?.id;
    const affected = relinked.map((session) => ({
      ...session,
      readId: (session.before ? (session.attemptId ?? openedBy(session.before)) : added?.id) ?? null,
    }));
    const readIds = [...new Set(affected.flatMap(({ readId }) => (readId === null ? [] : [readId])))];

    const placed = affected.filter((session) => session.after !== null);
    if (placed.length > 0) {
      await this.repo.unlinkSessions(
        tx,
        userId,
        placed.map((session) => session.id),
      );
      await this.repo.linkDatedStats(
        tx,
        userId,
        bookId,
        placed.map((session) => session.sessionId),
        timeZone,
      );
      for (const readId of readIds) {
        const own = placed.filter((session) => session.readId === readId).map((session) => session.id);
        if (own.length > 0) await this.repo.linkToOwnRead(tx, userId, bookId, readId, own, timeZone, readId === added?.id);
      }
    }

    // Other sessions of the read may be missing here, so its start only moves with one that could have set it:
    // one that is gone from its first day, or one of its own from before that.
    const linkedTo = await this.repo.findSessionReads(
      tx,
      userId,
      placed.map((session) => session.id),
    );
    const restart = inferred.filter((read) =>
      affected.some(
        ({ id, readId, before, after }) =>
          (readId === read.id && before && day(before.startedAt) <= read.startedOn) ||
          (after && linkedTo.get(id) === read.id && day(after.startedAt) < read.startedOn),
      ),
    );
    for (const read of restart) await this.repo.linkSessionsToRead(tx, userId, bookId, read.id, timeZone);
    await this.repo.moveInferredStarts(tx, userId, bookId, restart, timeZone);
  }
}
