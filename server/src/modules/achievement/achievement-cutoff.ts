import { gte, sql, type AnyColumn, type SQL } from 'drizzle-orm';
import type { ReadingAttemptOutcome } from '@bookorbit/types';

import { toTimeZoneStartOfDay } from '../../common/utils/timezone.utils';
import { annotations, readingAttempts, readingSessions, userBookRatings, userReadingDailyStats } from '../../db/schema';

/**
 * Where a user's achievements start counting after a reset: the first counted day in their own calendar,
 * and the moment that day begins in their timezone. Reading before it is invisible to every achievement
 * check, so a backfill or a late device sync cannot earn back what the reset removed.
 */
export interface AchievementCutoff {
  day: string;
  from: Date;
}

export function toAchievementCutoff(countFrom: string | null | undefined, timeZone: string): AchievementCutoff | null {
  if (!countFrom) return null;
  return { day: countFrom, from: toTimeZoneStartOfDay(countFrom, timeZone) };
}

/*
 * Cutoff filters. Every query over the user's reading takes the reset cutoff and applies the filter for
 * the rows it reads, each judged by when it happened; with no cutoff they add nothing. A read happened
 * when it ended, so a finished book counts through a completed read that ended on or after the cutoff
 * day, and an undated read never counts after a reset.
 */

export function readClosedSince(cutoff: AchievementCutoff, userId: number, bookId: AnyColumn | SQL, outcome: ReadingAttemptOutcome): SQL {
  return sql`exists (
    select 1 from reading_attempts counted_read
    where counted_read.user_id = ${userId}
      and counted_read.book_id = ${bookId}
      and counted_read.outcome = ${outcome}
      and counted_read.deleted_at is null
      and counted_read.ended_on >= ${cutoff.day}::date
  )`;
}

export function finishedSince(cutoff: AchievementCutoff | null, userId: number, bookId: AnyColumn | SQL): SQL | undefined {
  return cutoff ? readClosedSince(cutoff, userId, bookId, 'completed') : undefined;
}

export function attemptEndedSince(cutoff: AchievementCutoff | null): SQL | undefined {
  return cutoff ? sql`${readingAttempts.endedOn} >= ${cutoff.day}::date` : undefined;
}

export function sessionSince(cutoff: AchievementCutoff | null): SQL | undefined {
  return cutoff ? gte(readingSessions.startedAt, cutoff.from) : undefined;
}

export function readingDaySince(cutoff: AchievementCutoff | null): SQL | undefined {
  return cutoff ? sql`${userReadingDailyStats.day} >= ${cutoff.day}::date` : undefined;
}

/**
 * Highlights that count towards achievements. One read from a file was made somewhere else, so it never does.
 * A device annotation keeps the time it was made on the device; created_at is only when it reached the server.
 */
export function annotationCounts(cutoff: AchievementCutoff | null): SQL {
  const madeHere = sql`${annotations.origin} <> 'import'`;
  return cutoff ? sql`${madeHere} and coalesce(${annotations.sourceCreatedAt}, ${annotations.createdAt}) >= ${rawInstant(cutoff)}` : madeHere;
}

export function ratingSince(cutoff: AchievementCutoff | null): SQL | undefined {
  return cutoff ? gte(userBookRatings.updatedAt, cutoff.from) : undefined;
}

/** `and <condition>` for raw queries, or nothing when there is no cutoff. */
export function andRaw(cutoff: AchievementCutoff | null, condition: (cutoff: AchievementCutoff) => SQL): SQL {
  return cutoff ? sql` and ${condition(cutoff)}` : sql``;
}

export function rawInstant(cutoff: AchievementCutoff): SQL {
  return sql`${cutoff.from.toISOString()}::timestamptz`;
}

export function rawDay(cutoff: AchievementCutoff): SQL {
  return sql`${cutoff.day}::date`;
}
