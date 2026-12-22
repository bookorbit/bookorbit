import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, exists, gt, gte, inArray, isNull, like, lt, lte, not, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { alias } from 'drizzle-orm/pg-core';

import { DB } from '../../db';
import { findReaderChangedSessions, lockKoreaderStats } from '../../db/reading-session-edits';
import * as schema from '../../db/schema';
import { chunk } from '../../common/utils/batch.utils';
import { buildDeviceSessionIdPrefix, buildSessionIdPrefix, koreaderSessionDeviceKey } from '../../common/utils/koreader-session-id.utils';
import {
  aggregateReadingSessionDailyStats,
  getDayRangeForDateKeys,
  getReadingSessionDayKeys,
  type ReadingDailyStatsSegment,
} from '../../common/utils/reading-daily-stats.utils';
import { resolveTimeZone } from '../../common/utils/timezone.utils';
import {
  KOREADER_MAX_EVENT_DURATION_SECONDS,
  KOREADER_SESSION_GAP_SECONDS,
  deriveKoreaderSessions,
  excludeTombstonedEvents,
  type DerivedKoreaderSession,
  type KoreaderPageEvent,
} from './koreader-stats.util';

type Db = NodePgDatabase<typeof schema>;
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

const BATCH_QUERY_SIZE = 200;

/** Postgres returns bigint aggregates as strings. */
function toSeconds(value: string | number | null | undefined): number | null {
  if (value == null) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Matches a stored page event that another device reported first: same book file, same page, same
 * start second, lower row id. Copying statistics between devices (a tool that merges
 * statistics.sqlite3, or a restored copy of it) hands one device another device's page events, and
 * the plugin uploads them under its own device id, where the per-device dedup key cannot see them.
 *
 * One page event is one reading act whichever device reports it, so the earliest row owns it and
 * the copies stay out of derivation. Without that the same minutes become one session per device
 * and every total, streak and achievement counts them once per device.
 *
 * Insert order decides the owner, under the per-book advisory lock ingest already holds, and row
 * ids never change: ownership cannot flip later, so uploading a copy never invalidates sessions
 * another device has already stored. Deleting the owner's rows promotes the next copy, which is
 * derived again the next time that device uploads into the window.
 */
function copiedFromAnotherDevice(tx: Tx, userId: number, bookFileId: number) {
  const owner = alias(schema.koreaderPageStats, 'owner_page_stat');
  return exists(
    tx
      .select({ one: sql`1` })
      .from(owner)
      .where(
        and(
          eq(owner.userId, userId),
          eq(owner.bookFileId, bookFileId),
          eq(owner.page, schema.koreaderPageStats.page),
          eq(owner.startTime, schema.koreaderPageStats.startTime),
          lt(owner.id, schema.koreaderPageStats.id),
        ),
      ),
  );
}

export interface IngestPageStatsResult {
  accepted: number;
  duplicates: number;
  insertedSessions: (DerivedKoreaderSession & { priorAttemptId?: number })[];
  updatedSessions: (DerivedKoreaderSession & { priorAttemptId?: number })[];
  deletedSessions: number;
}

/** Where a copied-event repair pass stopped, so the next batch resumes at the following book file. */
export interface CopiedStatsRepairCursor {
  userId: number;
  bookFileId: number;
}

export interface CopiedStatsRepairBatch {
  bookFiles: number;
  removedSessions: number;
  nextCursor: CopiedStatsRepairCursor | null;
}

@Injectable()
export class KoreaderPluginRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  async ingestAndDeriveForBook(
    tx: Tx,
    params: {
      userId: number;
      bookFileId: number;
      bookId: number;
      libraryId: number;
      deviceId: string;
      events: KoreaderPageEvent[];
      timeZone: string;
    },
  ): Promise<IngestPageStatsResult> {
    const { userId, bookFileId, deviceId, events } = params;

    await lockKoreaderStats(tx, userId, bookFileId);
    const inserted = await tx
      .insert(schema.koreaderPageStats)
      .values(
        events.map((event) => ({
          userId,
          bookFileId,
          deviceId,
          page: event.page,
          startTime: event.startTime,
          durationSeconds: event.durationSeconds,
          totalPages: event.totalPages,
        })),
      )
      .onConflictDoNothing({
        target: [
          schema.koreaderPageStats.userId,
          schema.koreaderPageStats.bookFileId,
          schema.koreaderPageStats.deviceId,
          schema.koreaderPageStats.page,
          schema.koreaderPageStats.startTime,
        ],
      })
      .returning({ startTime: schema.koreaderPageStats.startTime });

    const accepted = inserted.length;
    const duplicates = events.length - accepted;
    if (accepted === 0) {
      return { accepted, duplicates, insertedSessions: [], updatedSessions: [], deletedSessions: 0 };
    }

    // Only the clusters the new events belong to can change, so derivation reads and
    // rewrites that window instead of the book's whole history on every batch.
    const window = await this.findAffectedWindow(tx, {
      userId,
      bookFileId,
      deviceId,
      firstInsertedStart: Math.min(...inserted.map((row) => row.startTime)),
      lastInsertedStart: Math.max(...inserted.map((row) => row.startTime)),
    });

    await this.migrateLegacySessions(tx, params, window);
    return { accepted, duplicates, ...(await this.deriveStoredWindow(tx, { ...params, legacyAttemptId: null }, window)) };
  }

  /**
   * Repairs history stored before a copied event was recognised as one: both devices derived a
   * session over the same minutes, so every total counted them twice. Re-deriving each window that
   * holds a copy leaves only the owning device's session and rewrites the affected days. Derivation
   * reads nothing but the stored events, so the pass is idempotent, and a book file whose events
   * reached a single device is never visited.
   *
   * Paged over the duplicate `(page, start time)` groups in book-file order: the group scan is
   * resumable, every group of one book file is contiguous, and repairing a book file covers all of
   * its windows, so the cursor skips straight to the next book file. Sessions still stored under
   * the legacy eight-character device key are upgraded by the ingest path's own migration, which
   * re-derives the same way, and are left to it.
   */
  async repairCopiedStatsBatch(cursor: CopiedStatsRepairCursor | null, limit: number): Promise<CopiedStatsRepairBatch> {
    const duplicateGroups = await this.db
      .select({ userId: schema.koreaderPageStats.userId, bookFileId: schema.koreaderPageStats.bookFileId })
      .from(schema.koreaderPageStats)
      .where(
        cursor
          ? sql`(${schema.koreaderPageStats.userId}, ${schema.koreaderPageStats.bookFileId}) > (${cursor.userId}, ${cursor.bookFileId})`
          : undefined,
      )
      .groupBy(
        schema.koreaderPageStats.userId,
        schema.koreaderPageStats.bookFileId,
        schema.koreaderPageStats.page,
        schema.koreaderPageStats.startTime,
      )
      // Only a second device can hold the same page at the same start second: the dedup key makes
      // one device's rows unique across page and start time.
      .having(sql`count(*) > 1`)
      .orderBy(schema.koreaderPageStats.userId, schema.koreaderPageStats.bookFileId)
      .limit(limit);

    if (duplicateGroups.length === 0) return { bookFiles: 0, removedSessions: 0, nextCursor: null };

    const bookFiles = [...new Map(duplicateGroups.map((group) => [`${group.userId}:${group.bookFileId}`, group])).values()];
    let removedSessions = 0;
    for (const bookFile of bookFiles) {
      removedSessions += await this.repairCopiedStatsForBookFile(bookFile.userId, bookFile.bookFileId);
    }

    const last = duplicateGroups.at(-1)!;
    return {
      bookFiles: bookFiles.length,
      removedSessions,
      nextCursor: duplicateGroups.length < limit ? null : { userId: last.userId, bookFileId: last.bookFileId },
    };
  }

  private async repairCopiedStatsForBookFile(userId: number, bookFileId: number): Promise<number> {
    const [target] = await this.db
      .select({ bookId: schema.bookFiles.bookId, libraryId: schema.books.libraryId, userSettings: schema.users.settings })
      .from(schema.bookFiles)
      .innerJoin(schema.books, eq(schema.books.id, schema.bookFiles.bookId))
      .innerJoin(schema.users, eq(schema.users.id, userId))
      .where(eq(schema.bookFiles.id, bookFileId))
      .limit(1);
    if (!target) return 0;

    const timeZone = resolveTimeZone((target.userSettings as { timezone?: unknown } | null)?.timezone, 'UTC');

    return this.db.transaction(async (tx) => {
      await lockKoreaderStats(tx, userId, bookFileId);

      const devices = await tx
        .selectDistinct({ deviceId: schema.koreaderPageStats.deviceId })
        .from(schema.koreaderPageStats)
        .where(
          and(
            eq(schema.koreaderPageStats.userId, userId),
            eq(schema.koreaderPageStats.bookFileId, bookFileId),
            copiedFromAnotherDevice(tx, userId, bookFileId),
          ),
        )
        .orderBy(schema.koreaderPageStats.deviceId);

      let removedSessions = 0;
      for (const { deviceId } of devices) {
        let repairedThrough = 0;
        for (;;) {
          const [earliestCopy] = await tx
            .select({ startTime: sql<string | number | null>`min(${schema.koreaderPageStats.startTime})` })
            .from(schema.koreaderPageStats)
            .where(
              and(
                eq(schema.koreaderPageStats.userId, userId),
                eq(schema.koreaderPageStats.bookFileId, bookFileId),
                eq(schema.koreaderPageStats.deviceId, deviceId),
                gt(schema.koreaderPageStats.startTime, repairedThrough),
                copiedFromAnotherDevice(tx, userId, bookFileId),
              ),
            );
          const startTime = toSeconds(earliestCopy?.startTime);
          if (startTime == null) break;

          const window = await this.findAffectedWindow(tx, {
            userId,
            bookFileId,
            deviceId,
            firstInsertedStart: startTime,
            lastInsertedStart: startTime,
          });
          const derived = await this.deriveStoredWindow(
            tx,
            { userId, bookFileId, bookId: target.bookId, libraryId: target.libraryId, deviceId, timeZone },
            window,
          );
          removedSessions += derived.deletedSessions;
          repairedThrough = Math.max(window.lastStart, startTime);
        }
      }

      return removedSessions;
    });
  }

  private async deriveStoredWindow(
    tx: Tx,
    params: {
      userId: number;
      bookFileId: number;
      bookId: number;
      libraryId: number;
      deviceId: string;
      timeZone: string;
      legacyAttemptId?: number | null;
    },
    window: { firstStart: number; lastStart: number; endSeconds: number },
  ): Promise<Pick<IngestPageStatsResult, 'insertedSessions' | 'updatedSessions' | 'deletedSessions'>> {
    const { userId, bookFileId, bookId, libraryId, deviceId, timeZone } = params;
    const windowEvents = await tx
      .select({
        page: schema.koreaderPageStats.page,
        startTime: schema.koreaderPageStats.startTime,
        durationSeconds: schema.koreaderPageStats.durationSeconds,
        totalPages: schema.koreaderPageStats.totalPages,
      })
      .from(schema.koreaderPageStats)
      .where(
        and(
          eq(schema.koreaderPageStats.userId, userId),
          eq(schema.koreaderPageStats.bookFileId, bookFileId),
          eq(schema.koreaderPageStats.deviceId, deviceId),
          gte(schema.koreaderPageStats.startTime, window.firstStart),
          lte(schema.koreaderPageStats.startTime, window.lastStart),
          not(copiedFromAnotherDevice(tx, userId, bookFileId)),
        ),
      )
      .orderBy(schema.koreaderPageStats.startTime, schema.koreaderPageStats.page);

    // The window still grows over suppressed events, tombstoned or copied from another device:
    // dropping events only widens the gaps between the rest, so its edges stay true cluster
    // boundaries, and a window over a copy still covers the stale session that copy once derived.
    const tombstones = await tx
      .select({ startTime: schema.koreaderSessionTombstones.startTime, endTime: schema.koreaderSessionTombstones.endTime })
      .from(schema.koreaderSessionTombstones)
      .where(
        and(
          eq(schema.koreaderSessionTombstones.userId, userId),
          eq(schema.koreaderSessionTombstones.bookFileId, bookFileId),
          inArray(schema.koreaderSessionTombstones.deviceKey, [koreaderSessionDeviceKey(deviceId), deviceId.slice(0, 8)]),
          lte(schema.koreaderSessionTombstones.startTime, window.lastStart),
          gt(schema.koreaderSessionTombstones.endTime, window.firstStart),
        ),
      );
    const changedByReader = await findReaderChangedSessions(tx, {
      userId,
      bookId,
      bookFileId,
      source: 'koreader',
      sessionIdPrefixes: [buildDeviceSessionIdPrefix(deviceId), `kor:${deviceId.slice(0, 8)}:`],
      from: new Date(window.firstStart * 1000),
      to: new Date(window.endSeconds * 1000),
    });
    const suppressed = [
      ...tombstones,
      ...changedByReader.map((session) => ({
        startTime: Math.floor(session.startedAt.getTime() / 1000),
        endTime: Math.ceil(session.endedAt.getTime() / 1000),
      })),
    ];

    const desired = deriveKoreaderSessions(excludeTombstonedEvents(windowEvents, suppressed), deviceId, bookFileId);
    const prefix = buildSessionIdPrefix(deviceId, bookFileId);

    // Selected by time overlap rather than by recomputed id: a merged cluster changes
    // its session id, and the superseded row is only findable by its time range.
    const existing = await tx
      .select({
        id: schema.readingSessions.id,
        attemptId: schema.readingSessions.attemptId,
        sessionId: schema.readingSessions.sessionId,
        startedAt: schema.readingSessions.startedAt,
        endedAt: schema.readingSessions.endedAt,
        durationSeconds: schema.readingSessions.durationSeconds,
        progressDelta: schema.readingSessions.progressDelta,
        endProgress: schema.readingSessions.endProgress,
      })
      .from(schema.readingSessions)
      .where(
        and(
          eq(schema.readingSessions.userId, userId),
          eq(schema.readingSessions.bookFileId, bookFileId),
          like(schema.readingSessions.sessionId, `${prefix}%`),
          isNull(schema.readingSessions.editedAt),
          lte(schema.readingSessions.startedAt, new Date(window.endSeconds * 1000)),
          gte(schema.readingSessions.endedAt, new Date(window.firstStart * 1000)),
        ),
      )
      .orderBy(schema.readingSessions.startedAt);

    const desiredById = new Map(desired.map((session) => [session.sessionId, session]));
    const existingById = new Map(existing.map((session) => [session.sessionId, session]));

    const toDelete = existing.filter((session) => !desiredById.has(session.sessionId));
    const toInsert = desired.filter((session) => !existingById.has(session.sessionId));
    const toUpdate = desired.filter((session) => {
      const current = existingById.get(session.sessionId);
      if (!current) return false;
      return (
        current.endedAt.getTime() !== session.endedAt.getTime() ||
        current.durationSeconds !== session.durationSeconds ||
        (current.progressDelta ?? null) !== (session.progressDelta ?? null) ||
        (current.endProgress ?? null) !== (session.endProgress ?? null)
      );
    });

    // Earlier events can change the cluster id. Carry a link across that replacement only
    // when the overlapping sessions agree about the read they belonged to.
    const priorAttempts = new Map<string, number>();
    let firstOverlap = 0;
    for (const session of desired) {
      while (firstOverlap < existing.length && existing[firstOverlap]!.endedAt < session.startedAt) firstOverlap++;
      const owners = new Set<number>();
      for (let index = firstOverlap; index < existing.length && existing[index]!.startedAt <= session.endedAt; index++) {
        const prior = existing[index]!;
        if (prior.endedAt >= session.startedAt && prior.attemptId !== null) owners.add(prior.attemptId);
      }
      const owner = existingById.get(session.sessionId)?.attemptId ?? (owners.size === 1 ? [...owners][0] : undefined);
      if (owner !== undefined) priorAttempts.set(session.sessionId, owner);
    }

    if (toDelete.length > 0) {
      await tx.delete(schema.readingSessions).where(
        and(
          inArray(
            schema.readingSessions.id,
            toDelete.map((session) => session.id),
          ),
          isNull(schema.readingSessions.editedAt),
        ),
      );
    }

    const upserts = [...toInsert, ...toUpdate];
    if (upserts.length > 0) {
      await tx
        .insert(schema.readingSessions)
        .values(
          upserts.map((session) => ({
            userId,
            bookFileId,
            bookId,
            attemptId:
              priorAttempts.get(session.sessionId) ??
              (params.legacyAttemptId !== undefined
                ? params.legacyAttemptId
                : sql`(select id from reading_attempts where user_id = ${userId} and book_id = ${bookId} and outcome is null and deleted_at is null limit 1)`),
            sessionId: session.sessionId,
            source: 'koreader' as const,
            startedAt: session.startedAt,
            endedAt: session.endedAt,
            durationSeconds: session.durationSeconds,
            progressDelta: session.progressDelta,
            endProgress: session.endProgress,
          })),
        )
        .onConflictDoUpdate({
          target: [schema.readingSessions.userId, schema.readingSessions.sessionId],
          set: {
            endedAt: sql`excluded.ended_at`,
            durationSeconds: sql`excluded.duration_seconds`,
            progressDelta: sql`excluded.progress_delta`,
            endProgress: sql`excluded.end_progress`,
            attemptId: sql`coalesce(${schema.readingSessions.attemptId}, excluded.attempt_id)`,
          },
          setWhere: isNull(schema.readingSessions.editedAt),
        });
    }

    const affectedDays = new Set<string>();
    for (const session of toDelete) {
      for (const day of getReadingSessionDayKeys(
        {
          startedAt: session.startedAt,
          endedAt: session.endedAt,
          durationSeconds: session.durationSeconds,
          progressDelta: session.progressDelta ?? null,
        },
        timeZone,
      )) {
        affectedDays.add(day);
      }
    }
    for (const session of upserts) {
      for (const day of getReadingSessionDayKeys(session, timeZone)) {
        affectedDays.add(day);
      }
    }

    if (affectedDays.size > 0) {
      await this.recomputeDailyStats(tx, userId, libraryId, [...affectedDays], timeZone);
    }

    return {
      insertedSessions: toInsert.map((session) => ({ ...session, priorAttemptId: priorAttempts.get(session.sessionId) })),
      updatedSessions: toUpdate.map((session) => ({ ...session, priorAttemptId: priorAttempts.get(session.sessionId) })),
      deletedSessions: toDelete.length,
    };
  }

  private async migrateLegacySessions(
    tx: Tx,
    params: { userId: number; bookFileId: number; bookId: number; libraryId: number; deviceId: string; timeZone: string },
    window: { firstStart: number; endSeconds: number },
  ): Promise<void> {
    const { userId, bookFileId, libraryId, timeZone } = params;
    const legacyKey = params.deviceId.slice(0, 8);
    const escapedKey = legacyKey.replace(/[\\%_]/g, '\\$&');
    for (;;) {
      const legacy = await tx
        .select({
          id: schema.readingSessions.id,
          startedAt: schema.readingSessions.startedAt,
          endedAt: schema.readingSessions.endedAt,
          durationSeconds: schema.readingSessions.durationSeconds,
          progressDelta: schema.readingSessions.progressDelta,
          attemptId: schema.readingSessions.attemptId,
        })
        .from(schema.readingSessions)
        .where(
          and(
            eq(schema.readingSessions.userId, userId),
            eq(schema.readingSessions.bookFileId, bookFileId),
            like(schema.readingSessions.sessionId, `kor:${escapedKey}:${bookFileId}:%`),
            isNull(schema.readingSessions.editedAt),
            lte(schema.readingSessions.startedAt, new Date(window.endSeconds * 1000)),
            gte(schema.readingSessions.endedAt, new Date(window.firstStart * 1000)),
          ),
        )
        .orderBy(schema.readingSessions.id)
        .limit(BATCH_QUERY_SIZE);
      if (legacy.length === 0) return;

      // Legacy rows lost the full device identity. Rebuild every contributing device's complete
      // clusters before removing a conflated row, retaining historical deletion suppression.
      const affectedDays = new Set<string>();
      for (const row of legacy) {
        let afterDevice: string | undefined;
        for (;;) {
          const devices = await tx
            .select({
              deviceId: schema.koreaderPageStats.deviceId,
              firstStart: sql<string>`min(${schema.koreaderPageStats.startTime})`,
              lastStart: sql<string>`max(${schema.koreaderPageStats.startTime})`,
            })
            .from(schema.koreaderPageStats)
            .where(
              and(
                eq(schema.koreaderPageStats.userId, userId),
                eq(schema.koreaderPageStats.bookFileId, bookFileId),
                like(schema.koreaderPageStats.deviceId, `${escapedKey}%`),
                afterDevice ? gt(schema.koreaderPageStats.deviceId, afterDevice) : undefined,
                gte(schema.koreaderPageStats.startTime, row.startedAt.getTime() / 1000),
                lt(schema.koreaderPageStats.startTime, row.endedAt.getTime() / 1000),
              ),
            )
            .groupBy(schema.koreaderPageStats.deviceId)
            .orderBy(schema.koreaderPageStats.deviceId)
            .limit(BATCH_QUERY_SIZE);
          if (devices.length === 0) break;
          for (const device of devices) {
            const deviceWindow = await this.findAffectedWindow(tx, {
              userId,
              bookFileId,
              deviceId: device.deviceId,
              firstInsertedStart: Number(device.firstStart),
              lastInsertedStart: Number(device.lastStart),
            });
            await this.deriveStoredWindow(tx, { ...params, deviceId: device.deviceId, legacyAttemptId: row.attemptId }, deviceWindow);
          }
          afterDevice = devices.at(-1)!.deviceId;
        }
        for (const day of getReadingSessionDayKeys(row, timeZone)) affectedDays.add(day);
      }
      await tx.delete(schema.readingSessions).where(
        inArray(
          schema.readingSessions.id,
          legacy.map((row) => row.id),
        ),
      );
      if (affectedDays.size > 0) await this.recomputeDailyStats(tx, userId, libraryId, [...affectedDays], timeZone);
    }
  }

  /**
   * Grows the newly inserted events outward over stored events until a gap strictly
   * larger than the session gap terminates each side, so the returned start-time range
   * holds only complete clusters. Sessions outside it cannot change.
   *
   * Batches are not guaranteed to be chronological: retries, plugin state resets, and
   * KOReader's own device-to-device statistics sync can deliver events older than
   * history the server already holds, and such an insert can merge a preceding and a
   * following cluster into one session.
   */
  private async findAffectedWindow(
    tx: Tx,
    params: { userId: number; bookFileId: number; deviceId: string; firstInsertedStart: number; lastInsertedStart: number },
  ): Promise<{ firstStart: number; lastStart: number; endSeconds: number }> {
    const { userId, bookFileId, deviceId } = params;
    const scope = and(
      eq(schema.koreaderPageStats.userId, userId),
      eq(schema.koreaderPageStats.bookFileId, bookFileId),
      eq(schema.koreaderPageStats.deviceId, deviceId),
    );
    const eventEnd = sql<string | number | null>`max(${schema.koreaderPageStats.startTime} + ${schema.koreaderPageStats.durationSeconds})`;

    let firstStart = params.firstInsertedStart;
    for (;;) {
      const [row] = await tx
        .select({ earliest: sql<string | number | null>`min(${schema.koreaderPageStats.startTime})` })
        .from(schema.koreaderPageStats)
        .where(
          and(
            scope,
            lt(schema.koreaderPageStats.startTime, firstStart),
            // The duration cap bounds how far back a chaining event can start, keeping
            // this an index range scan instead of a walk over the book's whole history.
            gte(schema.koreaderPageStats.startTime, firstStart - KOREADER_SESSION_GAP_SECONDS - KOREADER_MAX_EVENT_DURATION_SECONDS),
            gte(sql`${schema.koreaderPageStats.startTime} + ${schema.koreaderPageStats.durationSeconds}`, firstStart - KOREADER_SESSION_GAP_SECONDS),
          ),
        );
      const earliest = toSeconds(row?.earliest);
      if (earliest == null || earliest >= firstStart) break;
      firstStart = earliest;
    }

    let lastStart = params.lastInsertedStart;
    const [seed] = await tx
      .select({ maxEnd: eventEnd })
      .from(schema.koreaderPageStats)
      .where(and(scope, gte(schema.koreaderPageStats.startTime, firstStart), lte(schema.koreaderPageStats.startTime, lastStart)));
    let endSeconds = toSeconds(seed?.maxEnd) ?? lastStart;

    for (;;) {
      const [row] = await tx
        .select({ latest: sql<string | number | null>`max(${schema.koreaderPageStats.startTime})`, maxEnd: eventEnd })
        .from(schema.koreaderPageStats)
        .where(
          and(
            scope,
            gt(schema.koreaderPageStats.startTime, lastStart),
            lte(schema.koreaderPageStats.startTime, endSeconds + KOREADER_SESSION_GAP_SECONDS),
          ),
        );
      const latest = toSeconds(row?.latest);
      if (latest == null || latest <= lastStart) break;
      lastStart = latest;
      endSeconds = Math.max(endSeconds, toSeconds(row?.maxEnd) ?? endSeconds);
    }

    return { firstStart, lastStart, endSeconds };
  }

  private async recomputeDailyStats(tx: Tx, userId: number, libraryId: number, days: string[], timeZone: string) {
    const affectedDays = [...new Set(days)].sort();
    if (affectedDays.length === 0) return;

    await this.lockDailyStats(tx, userId, libraryId);

    await tx
      .delete(schema.userReadingDailyStats)
      .where(
        and(
          eq(schema.userReadingDailyStats.userId, userId),
          eq(schema.userReadingDailyStats.libraryId, libraryId),
          inArray(schema.userReadingDailyStats.day, affectedDays),
        ),
      );

    const range = getDayRangeForDateKeys(affectedDays, timeZone);
    if (!range) return;

    const rows = await tx
      .select({
        startedAt: schema.readingSessions.startedAt,
        endedAt: schema.readingSessions.endedAt,
        durationSeconds: schema.readingSessions.durationSeconds,
        progressDelta: schema.readingSessions.progressDelta,
      })
      .from(schema.readingSessions)
      .innerJoin(schema.books, eq(schema.books.id, schema.readingSessions.bookId))
      .where(
        and(
          eq(schema.readingSessions.userId, userId),
          eq(schema.books.libraryId, libraryId),
          lt(schema.readingSessions.startedAt, range.end),
          gt(schema.readingSessions.endedAt, range.start),
        ),
      );

    const segments = aggregateReadingSessionDailyStats(
      rows.map((row) => ({
        startedAt: row.startedAt,
        endedAt: row.endedAt,
        durationSeconds: row.durationSeconds,
        progressDelta: row.progressDelta ?? null,
      })),
      timeZone,
      new Set(affectedDays),
    );
    await this.insertDailyStatsSegments(tx, userId, libraryId, segments);
  }

  private async lockDailyStats(tx: Tx, userId: number, libraryId: number): Promise<void> {
    await tx.execute(sql`select pg_advisory_xact_lock(${userId}::int, ${libraryId}::int)`);
  }

  private async insertDailyStatsSegments(tx: Tx, userId: number, libraryId: number, segments: ReadingDailyStatsSegment[]): Promise<void> {
    if (segments.length === 0) return;

    const now = new Date();
    await tx
      .insert(schema.userReadingDailyStats)
      .values(
        segments.map((segment) => ({
          userId,
          libraryId,
          day: segment.day,
          readingSeconds: segment.readingSeconds,
          progressDelta: segment.progressDelta,
          sessionsCount: segment.sessionsCount,
          updatedAt: now,
        })),
      )
      .onConflictDoUpdate({
        target: [schema.userReadingDailyStats.userId, schema.userReadingDailyStats.libraryId, schema.userReadingDailyStats.day],
        set: {
          readingSeconds: sql`excluded.reading_seconds`,
          progressDelta: sql`excluded.progress_delta`,
          sessionsCount: sql`excluded.sessions_count`,
          updatedAt: now,
        },
      });
  }

  async getRatings(userId: number, bookIds: number[]): Promise<Map<number, { rating: number | null; updatedAt: Date }>> {
    const ratings = new Map<number, { rating: number | null; updatedAt: Date }>();
    for (const batch of chunk([...new Set(bookIds)], BATCH_QUERY_SIZE)) {
      const rows = await this.db
        .select({
          bookId: schema.userBookRatings.bookId,
          rating: schema.userBookRatings.rating,
          updatedAt: schema.userBookRatings.updatedAt,
        })
        .from(schema.userBookRatings)
        .where(and(eq(schema.userBookRatings.userId, userId), inArray(schema.userBookRatings.bookId, batch)));
      for (const row of rows) {
        ratings.set(row.bookId, { rating: row.rating, updatedAt: row.updatedAt });
      }
    }
    return ratings;
  }

  /**
   * Entries must already be deduplicated by book: Postgres rejects an ON CONFLICT
   * DO UPDATE that would touch the same row twice in one statement.
   */
  async upsertRatings(userId: number, entries: { bookId: number; rating: number | null }[], updatedAt: Date): Promise<void> {
    for (const batch of chunk(entries, BATCH_QUERY_SIZE)) {
      await this.db
        .insert(schema.userBookRatings)
        .values(batch.map((entry) => ({ userId, bookId: entry.bookId, rating: entry.rating, updatedAt })))
        .onConflictDoUpdate({
          target: [schema.userBookRatings.userId, schema.userBookRatings.bookId],
          set: {
            rating: sql`excluded.rating`,
            ratingExact: sql`case when ${schema.userBookRatings.rating} = excluded.rating then ${schema.userBookRatings.ratingExact} end`,
            updatedAt: sql`excluded.updated_at`,
          },
        });
    }
  }

  async upsertSweep(data: {
    userId: number;
    deviceId: string;
    deviceModel: string;
    pluginVersion: string;
    booksMatched: number;
    pageStatsUploaded: number;
    annotationsUpserted: number;
  }): Promise<Date> {
    const lastSweepAt = new Date();
    await this.db
      .insert(schema.koreaderDeviceSweeps)
      .values({
        userId: data.userId,
        deviceId: data.deviceId,
        deviceModel: data.deviceModel,
        pluginVersion: data.pluginVersion,
        lastSweepAt,
        lastSweepBooksMatched: data.booksMatched,
        lastSweepPageStats: data.pageStatsUploaded,
        lastSweepAnnotations: data.annotationsUpserted,
      })
      .onConflictDoUpdate({
        target: [schema.koreaderDeviceSweeps.userId, schema.koreaderDeviceSweeps.deviceId],
        set: {
          deviceModel: data.deviceModel,
          pluginVersion: data.pluginVersion,
          lastSweepAt,
          lastSweepBooksMatched: data.booksMatched,
          lastSweepPageStats: data.pageStatsUploaded,
          lastSweepAnnotations: data.annotationsUpserted,
        },
      });
    return lastSweepAt;
  }

  async listSweeps(userId: number) {
    return this.db
      .select()
      .from(schema.koreaderDeviceSweeps)
      .where(eq(schema.koreaderDeviceSweeps.userId, userId))
      .orderBy(desc(schema.koreaderDeviceSweeps.lastSweepAt));
  }

  async listDevicePluginVersions(userId: number): Promise<(string | null)[]> {
    const rows = await this.db
      .selectDistinct({ pluginVersion: schema.koreaderDeviceSweeps.pluginVersion })
      .from(schema.koreaderDeviceSweeps)
      .where(eq(schema.koreaderDeviceSweeps.userId, userId));
    return rows.map((row) => row.pluginVersion);
  }

  async getPluginTotals(userId: number): Promise<{
    matchedBooks: number;
    pageStatEvents: number;
    annotations: number;
    trashedAnnotations: number;
    pendingDeletes: number;
    failedPositions: number;
    unmatchedBooks: number;
  }> {
    const result = await this.db.execute<{
      matched_books: string | number;
      page_stat_events: string | number;
      annotations: string | number;
      trashed_annotations: string | number;
      pending_deletes: string | number;
      failed_positions: string | number;
      unmatched_books: string | number;
    }>(sql`
      select
        (select count(distinct t.book_file_id) from (
          select book_file_id from koreader_page_stats where user_id = ${userId}
          union
          select ap.book_file_id from annotation_positions ap
            join annotations a on a.id = ap.annotation_id
            where a.user_id = ${userId} and a.origin = 'koreader' and ap.book_file_id is not null and ap.format in ('xpointer', 'pdf')
        ) t) as matched_books,
        (select count(*) from koreader_page_stats where user_id = ${userId}) as page_stat_events,
        (select count(*) from annotations where user_id = ${userId} and origin = 'koreader' and deleted_at is null) as annotations,
        (select count(*) from annotations where user_id = ${userId} and deleted_at is not null) as trashed_annotations,
        (select count(*) from annotation_sync_state s
          join annotations a on a.id = s.annotation_id
          where s.user_id = ${userId} and a.deleted_at is not null and s.delete_acked_at is null) as pending_deletes,
        (select count(*) from annotation_positions ap
          join annotations a on a.id = ap.annotation_id
          where ap.user_id = ${userId} and a.deleted_at is null and ap.status = 'failed') as failed_positions,
        (select count(*) from koreader_unmatched_books
          where user_id = ${userId}
            and source in ('current_file', 'file')
            and metadata_ambiguous = false) as unmatched_books
    `);
    const row = result.rows[0];
    return {
      matchedBooks: Number(row?.matched_books ?? 0),
      pageStatEvents: Number(row?.page_stat_events ?? 0),
      annotations: Number(row?.annotations ?? 0),
      trashedAnnotations: Number(row?.trashed_annotations ?? 0),
      pendingDeletes: Number(row?.pending_deletes ?? 0),
      failedPositions: Number(row?.failed_positions ?? 0),
      unmatchedBooks: Number(row?.unmatched_books ?? 0),
    };
  }

  async getGlobalMaxFileTimestamp(): Promise<Date | null> {
    // A global file change may invalidate an unrelated user's token, which is harmless.
    // The expression index makes this one probe instead of scanning all accessible files.
    const [row] = await this.db
      .select({ maxTs: sql<Date | string | null>`greatest(${schema.bookFiles.createdAt}, ${schema.bookFiles.updatedAt})` })
      .from(schema.bookFiles)
      .orderBy(sql`greatest(${schema.bookFiles.createdAt}, ${schema.bookFiles.updatedAt}) desc`)
      .limit(1);

    return row?.maxTs ? new Date(row.maxTs) : null;
  }

  async getHashLinkVersion(userId: number): Promise<{ count: number; maxTs: Date | null }> {
    const [row] = await this.db
      .select({
        count: sql<number | string>`count(*)`,
        maxTs: sql<Date | string | null>`max(${schema.koreaderBookHashLinks.updatedAt})`,
      })
      .from(schema.koreaderBookHashLinks)
      .where(eq(schema.koreaderBookHashLinks.userId, userId));

    return { count: Number(row?.count ?? 0), maxTs: row?.maxTs ? new Date(row.maxTs) : null };
  }

  async getHashHistoryVersion(accessibleLibraryIds: number[] | null): Promise<string> {
    if (accessibleLibraryIds !== null && accessibleLibraryIds.length === 0) return '';
    const rows = await this.db
      .select({ id: schema.libraries.id, revision: sql<string>`${schema.libraries.koreaderHashRevision}::text` })
      .from(schema.libraries)
      .where(accessibleLibraryIds ? inArray(schema.libraries.id, accessibleLibraryIds) : undefined)
      .orderBy(schema.libraries.id);
    return rows.map((row) => `${row.id}:${row.revision}`).join(',');
  }
}
