import { READING_TIMELINE_HIGHLIGHTS_MAX } from '@bookorbit/types';

import {
  buildTimelineDays,
  progressSpan,
  sessionParts,
  type TimelineHighlightRow,
  type TimelineReadRow,
  type TimelineRows,
  type TimelineSessionRow,
} from './timeline-days';

const DAY = '2026-03-10';
const NEW_YORK = 'America/New_York';
const OPEN = { from: null, to: null };

let nextId = 1;
beforeEach(() => {
  nextId = 1;
});

function session(startedAt: string, minutes: number, fields: Partial<TimelineSessionRow> = {}): TimelineSessionRow {
  const start = new Date(startedAt.length === 5 ? `${DAY}T${startedAt}:00Z` : startedAt);
  const bookId = fields.bookId ?? 1;
  return {
    id: nextId++,
    bookId,
    workKey: `b${bookId}`,
    format: 'EPUB',
    source: 'web',
    sessionType: 'read',
    startedAt: start,
    endedAt: new Date(start.getTime() + minutes * 60_000),
    durationSeconds: Math.round(minutes * 60),
    progressDelta: null,
    endProgress: null,
    ...fields,
  };
}

function read(fields: Partial<TimelineReadRow> = {}): TimelineReadRow {
  const bookId = fields.bookId === undefined ? 1 : fields.bookId;
  return {
    attemptId: nextId++,
    bookId,
    workKey: `b${bookId}`,
    title: 'Night Owl',
    startedOn: null,
    endedOn: null,
    outcome: null,
    rating: null,
    earlierReads: 0,
    ...fields,
  };
}

function highlight(time: string, fields: Partial<TimelineHighlightRow> = {}): TimelineHighlightRow {
  const bookId = fields.bookId ?? 1;
  return {
    id: nextId++,
    bookId,
    workKey: `b${bookId}`,
    day: DAY,
    text: 'A line',
    note: null,
    color: 'yellow',
    createdAt: `${DAY}T${time}:00.000Z`,
    bookDayCount: 1,
    ...fields,
  };
}

function rows(fields: Partial<TimelineRows>): TimelineRows {
  return { sessions: [], reads: [], highlights: [], journal: [], achievements: [], removedSeconds: new Map(), ...fields };
}

function build(fields: Partial<TimelineRows>, options: Partial<Parameters<typeof buildTimelineDays>[1]> = {}) {
  return buildTimelineDays(rows(fields), { timeZone: 'UTC', range: OPEN, order: 'oldest', ...options });
}

function oneDay(fields: Partial<TimelineRows>, options: Partial<Parameters<typeof buildTimelineDays>[1]> = {}) {
  const days = build(fields, options);
  expect(days).toHaveLength(1);
  return days[0]!;
}

describe('sittings', () => {
  it('joins sessions less than ten minutes apart and starts a new sitting at exactly ten', () => {
    const joined = oneDay({ sessions: [session('09:00', 20), session('2026-03-10T09:29:59Z', 10)] });
    expect(joined.sittings).toHaveLength(1);
    expect(joined.sittings[0]).toMatchObject({
      key: '1',
      startedAt: '2026-03-10T09:00:00.000Z',
      endedAt: '2026-03-10T09:39:59.000Z',
      seconds: 1800,
      titleDay: null,
    });
    expect(joined.sittings[0]!.sessions.map((part) => part.id)).toEqual([1, 2]);

    const apart = oneDay({ sessions: [session('09:00', 20), session('09:30', 10)] });
    expect(apart.sittings.map((sitting) => sitting.seconds)).toEqual([1200, 600]);
  });

  it('measures the gap from the latest end when sessions overlap', () => {
    const day = oneDay({ sessions: [session('09:00', 60), session('09:10', 5), session('10:05', 10)] });
    expect(day.sittings).toHaveLength(1);
    expect(day.sittings[0]).toMatchObject({ endedAt: '2026-03-10T10:15:00.000Z', seconds: 75 * 60 });
  });

  it('keeps reading and listening to one edition apart, text to speech counting as listening', () => {
    const day = oneDay({
      sessions: [session('09:00', 20), session('09:05', 10, { sessionType: 'tts', source: 'ios' }), session('09:16', 5, { sessionType: 'listen' })],
    });
    expect(day.sittings.map((sitting) => [sitting.medium, sitting.seconds, sitting.sessions.length])).toEqual([
      ['reading', 1200, 1],
      ['listening', 900, 2],
    ]);
    expect(day).toMatchObject({ seconds: 2100, readingSeconds: 1200, listeningSeconds: 900 });
  });

  it('gives each edition of a title its own sitting, with the total of both on every one of them', () => {
    const day = oneDay({
      sessions: [
        session('09:00', 20, { workKey: 'g7', progressDelta: 5, endProgress: 45 }),
        session('09:05', 30, { bookId: 2, workKey: 'g7', sessionType: 'listen', format: 'M4B', progressDelta: 6, endProgress: 50 }),
        session('12:00', 10, { bookId: 2, workKey: 'g7', sessionType: 'listen', format: 'M4B', progressDelta: 2, endProgress: 52 }),
        session('13:00', 5, { bookId: 3 }),
      ],
    });
    expect(day.sittings.map((sitting) => sitting.bookId)).toEqual([1, 2, 2, 3]);
    // The position runs over the edition used last: a percentage of one is not a percentage of the other.
    const total = { seconds: 3600, listeningSeconds: 2400, sittings: 3, progressFrom: 44, progressTo: 52 };
    expect(day.sittings.slice(0, 3).map((sitting) => sitting.titleDay)).toEqual([total, total, total]);
    expect(day.sittings[3]!.titleDay).toBeNull();
  });

  it('names every device and format of a sitting once, in the order they were used', () => {
    const [sitting] = oneDay({
      sessions: [
        session('09:00', 5, { source: 'kobo', format: 'KEPUB' }),
        session('09:06', 5, { source: 'web', format: null }),
        session('09:12', 5, { source: 'kobo', format: 'EPUB' }),
      ],
    }).sittings;
    expect(sitting).toMatchObject({ devices: ['kobo', 'web'], formats: ['KEPUB', 'EPUB'] });
  });
});

describe('a session across midnight', () => {
  it('belongs to both days, each with its share of the time and the position it reached there', () => {
    const days = build({ sessions: [session('2026-03-10T23:30:00Z', 60, { progressDelta: 10, endProgress: 50 })] });
    expect(days.map((day) => [day.day, day.seconds])).toEqual([
      ['2026-03-10', 1800],
      ['2026-03-11', 1800],
    ]);
    expect(days[0]!.sittings[0]).toMatchObject({
      key: '1',
      startedAt: '2026-03-10T23:30:00.000Z',
      endedAt: '2026-03-11T00:00:00.000Z',
      crossesMidnight: true,
      progressFrom: 40,
      progressTo: 45,
    });
    expect(days[1]!.sittings[0]).toMatchObject({
      key: '1',
      startedAt: '2026-03-11T00:00:00.000Z',
      endedAt: '2026-03-11T00:30:00.000Z',
      crossesMidnight: true,
      progressFrom: 45,
      progressTo: 50,
    });
    expect(days[1]!.sittings[0]!.sessions[0]).toMatchObject({
      startedAt: '2026-03-10T23:30:00.000Z',
      endedAt: '2026-03-11T00:30:00.000Z',
      durationSeconds: 3600,
      secondsOnDay: 1800,
      endProgress: 50,
    });
  });

  it('knows the first day only by the gain: with just an end, that day has no position', () => {
    const days = build({ sessions: [session('2026-03-10T23:30:00Z', 60, { endProgress: 50 })] });
    expect(days.map((day) => [day.sittings[0]!.progressFrom, day.sittings[0]!.progressTo])).toEqual([
      [null, null],
      [null, 50],
    ]);
  });

  it('is cut at the reader’s own midnight on the night the clock changes', () => {
    // New York skips 02:00 to 03:00 on 2026-03-08, so 23:00 to 04:00 on the clock is four hours.
    const spring = sessionParts(session('2026-03-08T04:00:00Z', 240, { progressDelta: 8, endProgress: 20 }), NEW_YORK);
    expect(spring.map(({ day, part }) => [day, part.secondsOnDay, part.progressFrom, part.progressTo])).toEqual([
      ['2026-03-07', 3600, 12, 14],
      ['2026-03-08', 10_800, 14, 20],
    ]);
    // The day the clock goes back has 25 hours, all of them its own.
    const autumn = sessionParts(session('2026-11-01T04:30:00Z', 24 * 60 + 60), NEW_YORK);
    expect(autumn.map(({ day, part, start, end }) => [day, part.secondsOnDay, start.toISOString(), end.toISOString()])).toEqual([
      ['2026-11-01', 88_200, '2026-11-01T04:30:00.000Z', '2026-11-02T05:00:00.000Z'],
      ['2026-11-02', 1800, '2026-11-02T05:00:00.000Z', '2026-11-02T05:30:00.000Z'],
    ]);
  });

  it('shows only the days asked for', () => {
    const sessions = [session('2026-03-10T23:30:00Z', 60)];
    expect(build({ sessions }, { range: { from: '2026-03-11', to: null } }).map((day) => day.day)).toEqual(['2026-03-11']);
    expect(build({ sessions }, { range: { from: null, to: '2026-03-10' } }).map((day) => day.day)).toEqual(['2026-03-10']);
  });
});

describe('progress', () => {
  it('runs from where the first session began to where the last one ended, never summed', () => {
    const [sitting] = oneDay({
      sessions: [session('09:00', 5, { progressDelta: 4, endProgress: 45 }), session('09:06', 5, { progressDelta: 4, endProgress: 44 })],
    }).sittings;
    expect(sitting).toMatchObject({ progressFrom: 41, progressTo: 44 });
  });

  it('has only an end when no gain was recorded, and nothing when neither is known', () => {
    expect(progressSpan([{ progressFrom: null, progressTo: 48 }])).toEqual({ progressFrom: null, progressTo: 48 });
    expect(progressSpan([{ progressFrom: null, progressTo: null }])).toEqual({ progressFrom: null, progressTo: null });
  });

  it('passes over later sessions that recorded no position', () => {
    expect(
      progressSpan([
        { progressFrom: 41, progressTo: 45 },
        { progressFrom: null, progressTo: 48 },
        { progressFrom: null, progressTo: null },
      ]),
    ).toEqual({ progressFrom: 41, progressTo: 48 });
  });

  it('claims no start when the first session did not record one', () => {
    expect(
      progressSpan([
        { progressFrom: null, progressTo: null },
        { progressFrom: 45, progressTo: 48 },
      ]),
    ).toEqual({ progressFrom: null, progressTo: 48 });
  });

  it('stays between 0 and 100 when a gain is larger than the position it led to', () => {
    const [sitting] = oneDay({ sessions: [session('09:00', 5, { progressDelta: 30, endProgress: 20 })] }).sittings;
    expect(sitting).toMatchObject({ progressFrom: 0, progressTo: 20 });
  });
});

describe('sittings under a minute', () => {
  it('fold into one line, also for a title that has a row, and still count toward the day', () => {
    const day = oneDay({
      sessions: [
        session('09:00', 20),
        session('11:00', 0.5),
        session('12:00', 0.25, { bookId: 2 }),
        session('13:00', 0.25, { bookId: 2, sessionType: 'listen' }),
        session('14:00', 1, { bookId: 3 }),
      ],
    });
    expect(day.sittings.map((sitting) => sitting.bookId)).toEqual([1, 3]);
    expect(day.brief).toMatchObject({ books: 2, seconds: 60 });
    expect(day.brief!.sittings.map((sitting) => [sitting.bookId, sitting.seconds])).toEqual([
      [1, 30],
      [2, 15],
      [2, 15],
    ]);
    expect(day).toMatchObject({ seconds: 1320, readingSeconds: 1305, listeningSeconds: 15 });
    expect(day.sittings[0]!.titleDay).toMatchObject({ seconds: 1230, sittings: 2 });
  });

  it('can be all a day has', () => {
    const day = oneDay({ sessions: [session('09:00', 0.5)] });
    expect(day.sittings).toEqual([]);
    expect(day.brief).toMatchObject({ books: 1, seconds: 30 });
  });
});

describe('milestones', () => {
  it('puts a start on the first sitting of the title and an ending on the last, in either order', () => {
    const fields = {
      sessions: [session('09:00', 20), session('11:00', 20), session('13:00', 20), session('14:00', 20, { bookId: 2 })],
      reads: [
        read({ attemptId: 90, endedOn: DAY, outcome: 'completed', startedOn: '2026-03-01', rating: 4.5, earlierReads: 1 }),
        read({ attemptId: 91, startedOn: DAY }),
      ],
    };
    const range = { from: DAY, to: DAY };
    const day = oneDay(fields, { range });
    expect(day.sittings.map((sitting) => sitting.milestones.map((milestone) => milestone.kind))).toEqual([['started'], [], ['completed'], []]);
    expect(day.sittings[2]!.milestones[0]).toEqual({
      attemptId: 90,
      kind: 'completed',
      bookId: 1,
      title: 'Night Owl',
      startedOn: '2026-03-01',
      endedOn: DAY,
      days: 10,
      rating: 4.5,
      earlierReads: 1,
    });
    expect(day.milestones).toEqual([]);
    expect(oneDay(fields, { range, order: 'newest' }).sittings.map((sitting) => sitting.milestones.map((milestone) => milestone.kind))).toEqual([
      [],
      ['completed'],
      [],
      ['started'],
    ]);
  });

  it('lets a linked edition carry the milestone', () => {
    const day = oneDay({
      sessions: [session('09:00', 20, { bookId: 2, workKey: 'g7' })],
      reads: [read({ workKey: 'g7', endedOn: DAY, outcome: 'completed' })],
    });
    expect(day.sittings[0]).toMatchObject({ bookId: 2, milestones: [{ kind: 'completed', bookId: 1, days: null }] });
    expect(day.milestones).toEqual([]);
  });

  it('gives a title without a row a line of its own, endings first', () => {
    const day = oneDay({
      sessions: [session('09:00', 20)],
      reads: [
        read({ attemptId: 90, bookId: 2, startedOn: DAY }),
        read({ attemptId: 91, bookId: 3, endedOn: DAY, outcome: 'abandoned' }),
        read({ attemptId: 92, bookId: null, workKey: 'r92', title: 'Gone Book', endedOn: DAY, outcome: 'skimmed' }),
      ],
    });
    expect(day.sittings[0]!.milestones).toEqual([]);
    expect(day.milestones.map((milestone) => [milestone.attemptId, milestone.kind, milestone.title])).toEqual([
      [91, 'abandoned', 'Night Owl'],
      [92, 'skimmed', 'Gone Book'],
      [90, 'started', 'Night Owl'],
    ]);
  });

  it('leaves a start on a book only opened briefly to that line, but never hides an ending there', () => {
    const day = oneDay({
      sessions: [session('09:00', 0.5)],
      reads: [read({ attemptId: 90, startedOn: DAY }), read({ attemptId: 91, endedOn: DAY, outcome: 'completed' })],
    });
    expect(day.brief!.sittings[0]!.milestones.map((milestone) => milestone.attemptId)).toEqual([90]);
    expect(day.milestones.map((milestone) => milestone.attemptId)).toEqual([91]);
  });

  it('shows a read that began and ended the same day once, as its ending', () => {
    const day = oneDay({ reads: [read({ startedOn: DAY, endedOn: DAY, outcome: 'completed' })] });
    expect(day.milestones).toEqual([expect.objectContaining({ kind: 'completed', days: 1 })]);
  });

  it('shows a longer read on both of its days, the start without stars', () => {
    const days = build({ reads: [read({ startedOn: '2026-03-07', endedOn: '2026-03-09', outcome: 'completed', rating: 5 })] });
    expect(days.map((day) => [day.day, day.milestones[0]!.kind, day.milestones[0]!.days, day.milestones[0]!.rating])).toEqual([
      ['2026-03-07', 'started', 3, null],
      ['2026-03-09', 'completed', 3, 5],
    ]);
  });
});

describe('highlights', () => {
  it('go to the sitting they were made in, or the nearest one of the title', () => {
    const day = oneDay({
      sessions: [session('09:00', 20, { workKey: 'g7' }), session('12:00', 20, { bookId: 2, workKey: 'g7' }), session('15:00', 20, { bookId: 3 })],
      highlights: [
        highlight('08:00', { id: 50, workKey: 'g7' }),
        highlight('09:10', { id: 51, workKey: 'g7' }),
        highlight('11:00', { id: 52, workKey: 'g7' }),
        highlight('15:10', { id: 53, workKey: 'g7', note: 'kept' }),
      ].map((mark) => ({ ...mark, bookDayCount: 4 })),
    });
    expect(day.sittings.map((sitting) => sitting.highlights.map((mark) => mark.id))).toEqual([[50, 51], [52, 53], []]);
    expect(day.sittings[1]!.highlights[1]).toEqual({
      id: 53,
      text: 'A line',
      note: 'kept',
      color: 'yellow',
      createdAt: '2026-03-10T15:10:00.000Z',
    });
    expect(day.highlights).toEqual([]);
  });

  it('get a line per book when the title has no row, one only opened briefly included', () => {
    const day = oneDay({
      sessions: [session('09:00', 0.5)],
      highlights: [highlight('09:00', { id: 50 }), highlight('10:00', { id: 51, bookId: 2 })],
    });
    expect(day.highlights.map((line) => [line.bookId, line.highlightCount, line.highlights.map((mark) => mark.id)])).toEqual([
      [1, 1, [50]],
      [2, 1, [51]],
    ]);
    expect(day.brief!.sittings[0]!.highlightCount).toBe(0);
  });

  it('send a limited number and always count them all, those the query left out included', () => {
    const sent = Array.from({ length: READING_TIMELINE_HIGHLIGHTS_MAX + 5 }, () => highlight('09:10', { bookDayCount: 300 }));
    const withRow = oneDay({ sessions: [session('09:00', 20), session('12:00', 20)], highlights: sent });
    expect(withRow.sittings.map((sitting) => [sitting.highlights.length, sitting.highlightCount])).toEqual([
      [READING_TIMELINE_HIGHLIGHTS_MAX, sent.length],
      [0, 300 - sent.length],
    ]);
    const without = oneDay({ highlights: sent });
    expect(without.highlights[0]!.highlights).toHaveLength(READING_TIMELINE_HIGHLIGHTS_MAX);
    expect(without.highlights[0]!.highlightCount).toBe(300);
  });
});

describe('busy days', () => {
  const busy = (count: number) =>
    Array.from({ length: count }, (_, index) => session(`${String(index + 5).padStart(2, '0')}:00`, 10 + index, { bookId: index + 1 }));

  it('show twelve sittings in full', () => {
    const day = oneDay({ sessions: busy(12) });
    expect(day.sittings).toHaveLength(12);
    expect(day.more).toBeNull();
  });

  it('show ten of thirteen and say what is left, in the order asked for', () => {
    const fields = {
      sessions: busy(13),
      reads: [
        read({ bookId: 1, workKey: 'b1', endedOn: DAY, outcome: 'completed' }),
        read({ bookId: 12, workKey: 'b12', endedOn: DAY, outcome: 'abandoned' }),
        read({ bookId: 13, workKey: 'b13', startedOn: DAY }),
      ],
    };
    const oldest = oneDay(fields);
    expect(oldest.sittings.map((sitting) => sitting.bookId)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(oldest.more).toEqual({ sittings: 3, seconds: (20 + 21 + 22) * 60, ended: 0, bookIds: [11, 12, 13] });

    const newest = oneDay(fields, { order: 'newest' });
    expect(newest.sittings.map((sitting) => sitting.bookId)).toEqual([13, 12, 11, 10, 9, 8, 7, 6, 5, 4]);
    expect(newest.more).toEqual({ sittings: 3, seconds: (10 + 11 + 12) * 60, ended: 1, bookIds: [3, 2, 1] });
    expect(newest.seconds).toBe(oldest.seconds);
    expect(oldest.seconds).toBe(busy(13).reduce((sum, item) => sum + item.durationSeconds, 0));
  });

  it('send every sitting when the whole day is asked for', () => {
    const day = oneDay({ sessions: busy(15) }, { full: true });
    expect(day.sittings).toHaveLength(15);
    expect(day.more).toBeNull();
  });

  it('do not count brief sittings toward the limit', () => {
    const day = oneDay({ sessions: [...busy(12), session('23:00', 0.5, { bookId: 40 })] });
    expect(day.sittings).toHaveLength(12);
    expect(day.more).toBeNull();
    expect(day.brief!.sittings).toHaveLength(1);
  });
});

describe('days', () => {
  it('count the time of removed books, alone or beside other reading', () => {
    const days = build({
      sessions: [session('09:00', 20)],
      removedSeconds: new Map([
        [DAY, 600],
        ['2026-03-09', 900],
      ]),
    });
    expect(days.map((day) => [day.day, day.seconds, day.readingSeconds, day.removedSeconds, day.sittings.length])).toEqual([
      ['2026-03-09', 900, 0, 900, 0],
      [DAY, 1800, 1200, 600, 1],
    ]);
  });

  it('come in the order asked for, without those that have nothing or lie outside the range', () => {
    const achievement = { key: 'first', name: 'First', description: 'd', iconName: 'book' };
    const fields: Partial<TimelineRows> = {
      sessions: [session('2026-03-05T09:00:00Z', 20)],
      reads: [
        read({ startedOn: '2026-03-01', endedOn: '2026-03-12', outcome: 'completed' }),
        read({ startedOn: null, endedOn: null, outcome: 'completed' }),
      ],
      highlights: [highlight('09:00', { day: '2026-03-07' })],
      journal: [
        { id: 1, bookId: 1, body: 'Kept', createdAt: '2026-03-08T09:00:00.000Z', day: '2026-03-08' },
        { id: 2, bookId: 1, body: 'Too late', createdAt: '2026-03-14T09:00:00.000Z', day: '2026-03-14' },
      ],
      achievements: [{ ...achievement, awardedAt: '2026-03-09T09:00:00.000Z', day: '2026-03-09' }],
      removedSeconds: new Map([['2026-03-11', 0]]),
    };
    const range = { from: '2026-03-02', to: '2026-03-12' };
    const days = build(fields, { range });
    expect(days.map((day) => day.day)).toEqual(['2026-03-05', '2026-03-07', '2026-03-08', '2026-03-09', '2026-03-12']);
    expect(days[2]!.journal).toEqual([{ id: 1, bookId: 1, body: 'Kept', createdAt: '2026-03-08T09:00:00.000Z' }]);
    expect(days[3]!.achievements).toEqual([{ ...achievement, awardedAt: '2026-03-09T09:00:00.000Z' }]);
    expect(build(fields, { range, order: 'newest' }).map((day) => day.day)).toEqual(days.map((day) => day.day).reverse());
    expect(build({})).toEqual([]);
  });
});
