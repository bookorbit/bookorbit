import { toDateKeyInTimeZone, toTimeZoneStartOfDay } from './timezone.utils';

export interface ReadingSessionDailyStatsInput {
  startedAt: Date;
  endedAt: Date;
  durationSeconds: number;
  progressDelta: number | null;
}

export interface ReadingDailyStatsSegment {
  day: string;
  readingSeconds: number;
  progressDelta: number;
  sessionsCount: number;
}

/** Less than this is a rounding difference, not the time a removed book left in the daily totals. */
export const REMOVED_SECONDS_MIN = 60;

export interface ReadingDailyStatsDayRange {
  start: Date;
  end: Date;
}

export function addDateKeyDays(dateKey: string, days: number): string {
  const [year, month, day] = dateKey.split('-').map(Number);
  const date = new Date(Date.UTC(year!, month! - 1, day! + days));
  return date.toISOString().slice(0, 10);
}

export function getReadingSessionDayKeys(session: ReadingSessionDailyStatsInput, timeZone: string): string[] {
  return splitReadingSessionByDay(session, timeZone).map((segment) => segment.day);
}

export function getDayRangeForDateKeys(days: string[], timeZone: string): ReadingDailyStatsDayRange | null {
  if (days.length === 0) return null;
  const sorted = [...new Set(days)].sort();
  const firstDay = sorted[0]!;
  const lastExclusive = addDateKeyDays(sorted[sorted.length - 1]!, 1);
  return {
    start: toTimeZoneStartOfDay(firstDay, timeZone),
    end: toTimeZoneStartOfDay(lastExclusive, timeZone),
  };
}

export function splitReadingSessionByDay(session: ReadingSessionDailyStatsInput, timeZone: string): ReadingDailyStatsSegment[] {
  if (session.durationSeconds <= 0) return [];

  const startMs = session.startedAt.getTime();
  const endMs = session.endedAt.getTime();
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return [];

  const wallClockMs = endMs - startMs;
  if (wallClockMs <= 0) {
    return [
      {
        day: toDateKeyInTimeZone(session.startedAt, timeZone),
        readingSeconds: session.durationSeconds,
        progressDelta: session.progressDelta ?? 0,
        sessionsCount: 1,
      },
    ];
  }

  const pieces: Array<{ day: string; rawSeconds: number; fractional: number }> = [];
  let cursor = new Date(startMs);

  while (cursor.getTime() < endMs) {
    const day = toDateKeyInTimeZone(cursor, timeZone);
    const nextDayStart = toTimeZoneStartOfDay(addDateKeyDays(day, 1), timeZone);
    const nextBoundaryMs = nextDayStart.getTime() > cursor.getTime() ? nextDayStart.getTime() : endMs;
    const segmentEndMs = Math.min(endMs, nextBoundaryMs);
    const overlapMs = Math.max(0, segmentEndMs - cursor.getTime());
    const rawSeconds = (session.durationSeconds * overlapMs) / wallClockMs;
    pieces.push({ day, rawSeconds, fractional: rawSeconds - Math.floor(rawSeconds) });
    cursor = new Date(segmentEndMs);
  }

  if (pieces.length === 0) return [];

  const secondsByIndex = pieces.map((piece) => Math.floor(piece.rawSeconds));
  let remainder = session.durationSeconds - secondsByIndex.reduce((sum, seconds) => sum + seconds, 0);
  const remainderOrder = pieces.map((piece, index) => ({ index, fractional: piece.fractional })).sort((a, b) => b.fractional - a.fractional);

  for (const { index } of remainderOrder) {
    if (remainder <= 0) break;
    secondsByIndex[index] += 1;
    remainder -= 1;
  }

  return pieces
    .map((piece, index) => {
      const readingSeconds = secondsByIndex[index] ?? 0;
      return {
        day: piece.day,
        readingSeconds,
        progressDelta: session.progressDelta == null ? 0 : session.progressDelta * (readingSeconds / session.durationSeconds),
        sessionsCount: 1,
      };
    })
    .filter((segment) => segment.readingSeconds > 0);
}

/**
 * Folds day segments into a running total. Split out from the aggregate below because a
 * rebuild that pages through a user's whole history has to accumulate across batches, which
 * a single call over one in-memory array cannot express.
 */
export function mergeReadingDailyStatsSegments(
  into: Map<string, ReadingDailyStatsSegment>,
  segments: readonly ReadingDailyStatsSegment[],
  days?: Set<string>,
): Map<string, ReadingDailyStatsSegment> {
  for (const segment of segments) {
    if (days && !days.has(segment.day)) continue;
    const existing = into.get(segment.day);
    if (existing) {
      existing.readingSeconds += segment.readingSeconds;
      existing.progressDelta += segment.progressDelta;
      existing.sessionsCount += segment.sessionsCount;
    } else {
      into.set(segment.day, { ...segment });
    }
  }
  return into;
}

export function sortReadingDailyStatsSegments(byDay: Map<string, ReadingDailyStatsSegment>): ReadingDailyStatsSegment[] {
  return [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day));
}

export function aggregateReadingSessionDailyStats(
  sessions: ReadingSessionDailyStatsInput[],
  timeZone: string,
  days?: Set<string>,
): ReadingDailyStatsSegment[] {
  const byDay = new Map<string, ReadingDailyStatsSegment>();
  for (const session of sessions) {
    mergeReadingDailyStatsSegments(byDay, splitReadingSessionByDay(session, timeZone), days);
  }
  return sortReadingDailyStatsSegments(byDay);
}

export type LibraryDailyStats = ReadonlyMap<number, ReadonlyMap<string, ReadingDailyStatsSegment>>;

/**
 * The daily totals of a reader once some sessions of one book changed. `sessions` is what theirs add up
 * to now, by library; `before` and `after` are the changed ones. A removed book leaves its time in
 * the totals with no session behind it, so whatever the sessions did not explain before stays. That
 * is judged over all libraries: a book that moved to another one has its time under the old one,
 * and that is explained.
 */
export function settleReadingDailyStats(params: {
  days: readonly string[];
  libraryId: number;
  stored: LibraryDailyStats;
  sessions: LibraryDailyStats;
  before: ReadonlyMap<string, ReadingDailyStatsSegment>;
  after: ReadonlyMap<string, ReadingDailyStatsSegment>;
}): Map<number, ReadingDailyStatsSegment[]> {
  const { days, libraryId, stored, sessions, before, after } = params;
  const libraryIds = [...new Set([...stored.keys(), ...sessions.keys()])].sort((a, b) => a - b);
  const settled = new Map<number, ReadingDailyStatsSegment[]>(libraryIds.map((id) => [id, []]));

  for (const day of days) {
    const rows = libraryIds.map((id) => {
      const total = stored.get(id)?.get(day);
      const now = sessions.get(id)?.get(day);
      const was = (field: 'readingSeconds' | 'progressDelta' | 'sessionsCount') =>
        (now?.[field] ?? 0) + (id === libraryId ? (before.get(day)?.[field] ?? 0) - (after.get(day)?.[field] ?? 0) : 0);
      return {
        id,
        now,
        seconds: (total?.readingSeconds ?? 0) - was('readingSeconds'),
        progressDelta: (total?.progressDelta ?? 0) - was('progressDelta'),
        sessionsCount: (total?.sessionsCount ?? 0) - was('sessionsCount'),
      };
    });
    const removed = rows.reduce((sum, row) => sum + row.seconds, 0);
    let left = removed >= REMOVED_SECONDS_MIN ? removed : 0;

    for (const { id, now, seconds, progressDelta, sessionsCount } of rows) {
      const kept = Math.min(left, Math.max(0, seconds));
      left -= kept;
      const readingSeconds = (now?.readingSeconds ?? 0) + kept;
      if (readingSeconds === 0) continue;
      settled.get(id)!.push({
        day,
        readingSeconds,
        progressDelta: (now?.progressDelta ?? 0) + (kept > 0 ? Math.max(0, progressDelta) * (kept / seconds) : 0),
        sessionsCount: (now?.sessionsCount ?? 0) + (kept > 0 ? Math.max(1, sessionsCount) : 0),
      });
    }
  }
  return settled;
}
