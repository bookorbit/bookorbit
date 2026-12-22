import { and, eq, gte, inArray, isNotNull, like, lte, or, sql, type SQL } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { ReadingSessionSource } from '@bookorbit/types';

import * as schema from './schema';
import { readingSessionDeletions, readingSessions } from './schema';

type Executor = Pick<NodePgDatabase<typeof schema>, 'select' | 'insert'>;

/**
 * What every update of a session by its reader sets beside the new values. The original is written
 * once: a second change keeps what was recorded first.
 */
export function readingSessionEditMark(): { editedAt: SQL; originalStartedAt: SQL; originalEndedAt: SQL; originalDurationSeconds: SQL } {
  return {
    editedAt: sql`now()`,
    originalStartedAt: sql`coalesce(${readingSessions.originalStartedAt}, ${readingSessions.startedAt})`,
    originalEndedAt: sql`coalesce(${readingSessions.originalEndedAt}, ${readingSessions.endedAt})`,
    originalDurationSeconds: sql`coalesce(${readingSessions.originalDurationSeconds}, ${readingSessions.durationSeconds})`,
  };
}

/** A session as it was first recorded, before its reader changed or deleted it. */
export interface RecordedSession {
  sessionId: string;
  sourceDeviceKey: string | null;
  startedAt: Date;
  endedAt: Date;
  durationSeconds: number;
}

/**
 * The sessions of one book and source that its reader changed or deleted, as first recorded, where
 * that recording overlaps the window. A device knows nothing of either, so whatever is worked out
 * from its totals or its page history has to count these as they were. With `bookFileId`, those of
 * the KOReader file count too when they stayed on another book: a file that moves takes its pages
 * along, not its sessions.
 */
export async function findReaderChangedSessions(
  tx: Executor,
  scope: { userId: number; bookId: number; bookFileId?: number; source: ReadingSessionSource; sessionIdPrefixes?: string[]; from: Date; to: Date },
): Promise<RecordedSession[]> {
  const { userId, bookId, bookFileId, source, sessionIdPrefixes, from, to } = scope;
  const prefixed = (column: typeof readingSessions.sessionId | typeof readingSessionDeletions.sessionId) =>
    sessionIdPrefixes ? or(...sessionIdPrefixes.map((prefix) => like(column, `${prefix.replace(/[\\%_]/g, '\\$&')}%`))) : undefined;

  const edited = await tx
    .select({
      sessionId: readingSessions.sessionId,
      sourceDeviceKey: readingSessions.sourceDeviceKey,
      startedAt: readingSessions.originalStartedAt,
      endedAt: readingSessions.originalEndedAt,
      durationSeconds: readingSessions.originalDurationSeconds,
    })
    .from(readingSessions)
    .where(
      and(
        eq(readingSessions.userId, userId),
        or(eq(readingSessions.bookId, bookId), bookFileId === undefined ? undefined : eq(readingSessions.bookFileId, bookFileId)),
        eq(readingSessions.source, source),
        isNotNull(readingSessions.editedAt),
        lte(readingSessions.originalStartedAt, to),
        gte(readingSessions.originalEndedAt, from),
        prefixed(readingSessions.sessionId),
      ),
    );
  const deleted = await tx
    .select({
      sessionId: readingSessionDeletions.sessionId,
      sourceDeviceKey: readingSessionDeletions.sourceDeviceKey,
      startedAt: readingSessionDeletions.startedAt,
      endedAt: readingSessionDeletions.endedAt,
      durationSeconds: readingSessionDeletions.durationSeconds,
    })
    .from(readingSessionDeletions)
    .where(
      and(
        eq(readingSessionDeletions.userId, userId),
        or(
          eq(readingSessionDeletions.bookId, bookId),
          bookFileId === undefined ? undefined : like(readingSessionDeletions.sessionId, `kor:%:${bookFileId}:%`),
        ),
        eq(readingSessionDeletions.source, source),
        lte(readingSessionDeletions.startedAt, to),
        gte(readingSessionDeletions.endedAt, from),
        prefixed(readingSessionDeletions.sessionId),
      ),
    );

  return [...edited.map((row) => ({ ...row, startedAt: row.startedAt!, endedAt: row.endedAt!, durationSeconds: row.durationSeconds! })), ...deleted];
}

/** Which of these session ids their reader deleted. */
export async function findDeletedSessionIds(tx: Executor, userId: number, sessionIds: string[]): Promise<Set<string>> {
  if (sessionIds.length === 0) return new Set();
  const rows = await tx
    .select({ sessionId: readingSessionDeletions.sessionId })
    .from(readingSessionDeletions)
    .where(and(eq(readingSessionDeletions.userId, userId), inArray(readingSessionDeletions.sessionId, sessionIds)));
  return new Set(rows.map((row) => row.sessionId));
}

/** Records sessions about to be deleted. A session entered by hand is left out: nothing sends one again. */
export async function recordSessionDeletions(
  tx: Executor,
  rows: Pick<
    typeof readingSessions.$inferSelect,
    | 'userId'
    | 'bookId'
    | 'sessionId'
    | 'source'
    | 'sourceDeviceKey'
    | 'startedAt'
    | 'endedAt'
    | 'durationSeconds'
    | 'originalStartedAt'
    | 'originalEndedAt'
    | 'originalDurationSeconds'
  >[],
): Promise<void> {
  const values = rows
    .filter((row) => row.source !== 'manual')
    .map((row) => ({
      userId: row.userId,
      bookId: row.bookId,
      sessionId: row.sessionId,
      source: row.source,
      sourceDeviceKey: row.sourceDeviceKey,
      startedAt: row.originalStartedAt ?? row.startedAt,
      endedAt: row.originalEndedAt ?? row.endedAt,
      durationSeconds: row.originalDurationSeconds ?? row.durationSeconds,
    }));
  if (values.length === 0) return;
  await tx.insert(readingSessionDeletions).values(values).onConflictDoNothing();
}

/** Held while a reader's KOReader sessions on a file are derived, and while the reader changes one. */
export async function lockKoreaderStats(tx: Pick<NodePgDatabase<typeof schema>, 'execute'>, userId: number, bookFileId: number): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`koreader-stats:${userId}:${bookFileId}`}, 0))`);
}
