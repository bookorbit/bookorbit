import { describe, expect, it } from 'vitest';

import {
  aggregateReadingSessionDailyStats,
  getDayRangeForDateKeys,
  getReadingSessionDayKeys,
  mergeReadingDailyStatsSegments,
  settleReadingDailyStats,
  sortReadingDailyStatsSegments,
  splitReadingSessionByDay,
  type ReadingDailyStatsSegment,
} from './reading-daily-stats.utils';

describe('reading daily stats utils', () => {
  it('keeps a same-day session on one local day', () => {
    const result = splitReadingSessionByDay(
      {
        startedAt: new Date('2026-04-15T10:00:00.000Z'),
        endedAt: new Date('2026-04-15T10:30:00.000Z'),
        durationSeconds: 1800,
        progressDelta: 4,
      },
      'UTC',
    );

    expect(result).toEqual([{ day: '2026-04-15', readingSeconds: 1800, progressDelta: 4, sessionsCount: 1 }]);
  });

  it('splits a continuous session across local midnight', () => {
    const result = splitReadingSessionByDay(
      {
        startedAt: new Date('2026-04-16T03:00:00.000Z'),
        endedAt: new Date('2026-04-16T04:30:00.000Z'),
        durationSeconds: 5400,
        progressDelta: 9,
      },
      'America/New_York',
    );

    expect(result).toEqual([
      { day: '2026-04-15', readingSeconds: 3600, progressDelta: 6, sessionsCount: 1 },
      { day: '2026-04-16', readingSeconds: 1800, progressDelta: 3, sessionsCount: 1 },
    ]);
  });

  it('splits a session across a midnight that a clock change skips', () => {
    // Santiago goes from 00:00 straight to 01:00 on 2026-09-06, so that day starts at 04:00 UTC.
    const session = {
      startedAt: new Date('2026-09-06T03:30:00.000Z'),
      endedAt: new Date('2026-09-06T04:30:00.000Z'),
      durationSeconds: 3600,
      progressDelta: 2,
    };

    expect(splitReadingSessionByDay(session, 'America/Santiago')).toEqual([
      { day: '2026-09-05', readingSeconds: 1800, progressDelta: 1, sessionsCount: 1 },
      { day: '2026-09-06', readingSeconds: 1800, progressDelta: 1, sessionsCount: 1 },
    ]);
    expect(getDayRangeForDateKeys(['2026-09-06'], 'America/Santiago')).toEqual({
      start: new Date('2026-09-06T04:00:00.000Z'),
      end: new Date('2026-09-07T03:00:00.000Z'),
    });
  });

  it('preserves total seconds when proportional pieces need rounding', () => {
    const result = splitReadingSessionByDay(
      {
        startedAt: new Date('2026-04-15T23:59:58.000Z'),
        endedAt: new Date('2026-04-16T00:00:01.000Z'),
        durationSeconds: 10,
        progressDelta: 1,
      },
      'UTC',
    );

    expect(result.reduce((sum, row) => sum + row.readingSeconds, 0)).toBe(10);
    expect(result.map((row) => row.day)).toEqual(['2026-04-15', '2026-04-16']);
  });

  it('does not truncate sessions that span more than 400 local days', () => {
    const result = splitReadingSessionByDay(
      {
        startedAt: new Date('2024-01-01T00:00:00.000Z'),
        endedAt: new Date('2025-06-01T00:00:00.000Z'),
        durationSeconds: 86400,
        progressDelta: 10,
      },
      'UTC',
    );

    expect(result.at(-1)?.day).toBe('2025-05-31');
    expect(result.reduce((sum, row) => sum + row.readingSeconds, 0)).toBe(86400);
    expect(result.reduce((sum, row) => sum + row.progressDelta, 0)).toBeCloseTo(10);
  });

  it('returns local day keys for every day touched by a session', () => {
    const result = getReadingSessionDayKeys(
      {
        startedAt: new Date('2026-04-16T03:00:00.000Z'),
        endedAt: new Date('2026-04-16T04:30:00.000Z'),
        durationSeconds: 5400,
        progressDelta: 9,
      },
      'America/New_York',
    );

    expect(result).toEqual(['2026-04-15', '2026-04-16']);
  });

  it('handles non-positive, invalid, and clockless sessions defensively', () => {
    expect(
      splitReadingSessionByDay(
        {
          startedAt: new Date('2026-04-15T10:00:00.000Z'),
          endedAt: new Date('2026-04-15T10:00:00.000Z'),
          durationSeconds: 0,
          progressDelta: null,
        },
        'UTC',
      ),
    ).toEqual([]);

    expect(
      splitReadingSessionByDay(
        {
          startedAt: new Date(Number.NaN),
          endedAt: new Date('2026-04-15T10:00:00.000Z'),
          durationSeconds: 60,
          progressDelta: null,
        },
        'UTC',
      ),
    ).toEqual([]);

    expect(
      splitReadingSessionByDay(
        {
          startedAt: new Date('2026-04-15T10:00:00.000Z'),
          endedAt: new Date('2026-04-15T09:59:00.000Z'),
          durationSeconds: 60,
          progressDelta: null,
        },
        'UTC',
      ),
    ).toEqual([{ day: '2026-04-15', readingSeconds: 60, progressDelta: 0, sessionsCount: 1 }]);
  });

  it('aggregates only requested affected days', () => {
    const result = aggregateReadingSessionDailyStats(
      [
        {
          startedAt: new Date('2026-04-15T23:00:00.000Z'),
          endedAt: new Date('2026-04-16T01:00:00.000Z'),
          durationSeconds: 7200,
          progressDelta: null,
        },
        {
          startedAt: new Date('2026-04-16T10:00:00.000Z'),
          endedAt: new Date('2026-04-16T10:30:00.000Z'),
          durationSeconds: 1800,
          progressDelta: 2,
        },
      ],
      'UTC',
      new Set(['2026-04-16']),
    );

    expect(result).toEqual([{ day: '2026-04-16', readingSeconds: 5400, progressDelta: 2, sessionsCount: 2 }]);
  });

  it('accumulates batched segments into the same totals as one pass over every session', () => {
    const sessions = [
      { startedAt: new Date('2026-04-15T08:00:00.000Z'), endedAt: new Date('2026-04-15T09:00:00.000Z'), durationSeconds: 3600, progressDelta: 3 },
      { startedAt: new Date('2026-04-15T20:00:00.000Z'), endedAt: new Date('2026-04-15T20:30:00.000Z'), durationSeconds: 1800, progressDelta: 1 },
      { startedAt: new Date('2026-04-16T07:00:00.000Z'), endedAt: new Date('2026-04-16T07:15:00.000Z'), durationSeconds: 900, progressDelta: null },
    ];

    const byDay = new Map<string, ReadingDailyStatsSegment>();
    for (const session of sessions) {
      mergeReadingDailyStatsSegments(byDay, aggregateReadingSessionDailyStats([session], 'UTC'));
    }

    expect(sortReadingDailyStatsSegments(byDay)).toEqual(aggregateReadingSessionDailyStats(sessions, 'UTC'));
  });

  it('merges without mutating the segments it was handed', () => {
    const incoming: ReadingDailyStatsSegment[] = [{ day: '2026-04-15', readingSeconds: 60, progressDelta: 1, sessionsCount: 1 }];
    const byDay = new Map<string, ReadingDailyStatsSegment>();

    mergeReadingDailyStatsSegments(byDay, incoming);
    mergeReadingDailyStatsSegments(byDay, [{ day: '2026-04-15', readingSeconds: 40, progressDelta: 2, sessionsCount: 1 }]);

    expect(byDay.get('2026-04-15')).toEqual({ day: '2026-04-15', readingSeconds: 100, progressDelta: 3, sessionsCount: 2 });
    expect(incoming[0]).toEqual({ day: '2026-04-15', readingSeconds: 60, progressDelta: 1, sessionsCount: 1 });
  });

  it('drops merged days outside the requested set and sorts what is left by day', () => {
    const byDay = mergeReadingDailyStatsSegments(
      new Map<string, ReadingDailyStatsSegment>(),
      [
        { day: '2026-04-16', readingSeconds: 30, progressDelta: 0, sessionsCount: 1 },
        { day: '2026-04-15', readingSeconds: 60, progressDelta: 0, sessionsCount: 1 },
        { day: '2026-04-14', readingSeconds: 90, progressDelta: 0, sessionsCount: 1 },
      ],
      new Set(['2026-04-15', '2026-04-16']),
    );

    expect(sortReadingDailyStatsSegments(byDay).map((segment) => segment.day)).toEqual(['2026-04-15', '2026-04-16']);
  });

  it('builds an exclusive UTC range for timezone-local affected days', () => {
    const range = getDayRangeForDateKeys(['2026-04-15', '2026-04-16'], 'America/New_York');

    expect(range?.start.toISOString()).toBe('2026-04-15T04:00:00.000Z');
    expect(range?.end.toISOString()).toBe('2026-04-17T04:00:00.000Z');
  });

  it('returns null for an empty affected-day range', () => {
    expect(getDayRangeForDateKeys([], 'UTC')).toBeNull();
  });
});

describe('settleReadingDailyStats', () => {
  const DAY = '2026-04-15';
  type Total = [seconds: number, progress?: number, count?: number];
  const on = (total: Total | undefined): Map<string, ReadingDailyStatsSegment> =>
    new Map(total ? [[DAY, { day: DAY, readingSeconds: total[0], progressDelta: total[1] ?? 0, sessionsCount: total[2] ?? 1 }]] : []);
  const byLibrary = (totals: Record<number, Total>) => new Map(Object.entries(totals).map(([id, total]) => [Number(id), on(total)]));
  const settle = (stored: Record<number, Total>, sessions: Record<number, Total>, change: { before?: Total; after?: Total }) => {
    const settled = settleReadingDailyStats({
      days: [DAY],
      libraryId: 1,
      stored: byLibrary(stored),
      sessions: byLibrary(sessions),
      before: on(change.before),
      after: on(change.after),
    });
    return Object.fromEntries([...settled].map(([id, rows]) => [id, rows.map((row) => [row.readingSeconds, row.progressDelta, row.sessionsCount])]));
  };

  it('counts what the sessions add up to', () => {
    expect(settle({ 1: [1800, 5] }, { 1: [600, 2] }, { before: [1800, 5], after: [600, 2] })).toEqual({ 1: [[600, 2, 1]] });
    expect(settle({}, { 1: [600, 2] }, { after: [600, 2] })).toEqual({ 1: [[600, 2, 1]] });
    expect(settle({ 1: [1800, 5] }, {}, { before: [1800, 5] })).toEqual({ 1: [] });
  });

  it('keeps the time no session explained before', () => {
    expect(settle({ 1: [5400, 12, 3] }, { 1: [600, 2] }, { before: [1800, 5], after: [600, 2] })).toEqual({ 1: [[4200, 9, 3]] });
    expect(settle({ 1: [5400, 12, 3] }, {}, { before: [1800, 5] })).toEqual({ 1: [[3600, 7, 2]] });
  });

  it('drops a rounding difference', () => {
    expect(settle({ 1: [1859, 5] }, { 1: [600, 2] }, { before: [1800, 5], after: [600, 2] })).toEqual({ 1: [[600, 2, 1]] });
    expect(settle({ 1: [1860, 5] }, { 1: [600, 2] }, { before: [1800, 5], after: [600, 2] })).toEqual({ 1: [[660, 2, 2]] });
  });

  it('takes the time of a book that changed library along', () => {
    expect(settle({ 2: [3600, 5] }, { 1: [600, 2] }, { before: [3600, 5], after: [600, 2] })).toEqual({ 1: [[600, 2, 1]], 2: [] });
    expect(settle({ 2: [7200, 10, 2] }, { 1: [600, 2], 2: [3600, 5] }, { before: [3600, 5], after: [600, 2] })).toEqual({
      1: [[600, 2, 1]],
      2: [[3600, 5, 1]],
    });
  });

  it('leaves removed time with the library it was in', () => {
    expect(settle({ 1: [1800, 5], 2: [900, 3] }, { 1: [600, 2] }, { before: [1800, 5], after: [600, 2] })).toEqual({
      1: [[600, 2, 1]],
      2: [[900, 3, 1]],
    });
  });

  it('adds up days that were never counted', () => {
    expect(settle({}, { 1: [2400, 7, 2] }, { before: [1800, 5], after: [600, 2] })).toEqual({ 1: [[2400, 7, 2]] });
  });
});
