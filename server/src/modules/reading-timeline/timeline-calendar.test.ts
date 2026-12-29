import type { TimelineCalendarGroup, TimelineCalendarNote } from './reading-timeline.repository';
import { buildTimelineCalendar } from './timeline-calendar';

function group(day: string, seconds: number, fields: Partial<TimelineCalendarGroup> = {}): TimelineCalendarGroup {
  const bookId = fields.bookId ?? 1;
  return { day, bookId, workKey: `b${bookId}`, medium: 'reading', device: 'web', seconds, ...fields };
}

const note = (kind: TimelineCalendarNote['kind'], day: string, count = 1): TimelineCalendarNote => ({ kind, day, count });
const linesOf = (groups: TimelineCalendarGroup[], notes: TimelineCalendarNote[] = [], removed = new Map<string, number>()) =>
  buildTimelineCalendar(groups, notes, removed).days[0]!.lines;

describe('buildTimelineCalendar', () => {
  it('adds up days and months, oldest first, whatever order the parts come in', () => {
    const { days, months } = buildTimelineCalendar(
      [
        group('2026-03-02', 600, { bookId: 2, medium: 'listening', device: 'ios' }),
        group('2026-02-27', 1200),
        group('2026-03-02', 300),
        group('2026-03-02', 60, { device: 'kobo' }),
        group('2026-03-05', 900, { device: 'ios' }),
      ],
      [note('completed', '2026-03-02', 2), note('stopped', '2026-03-05'), note('highlight', '2026-03-05', 7), note('completed', '2026-03-09')],
      new Map([['2026-03-04', 1800]]),
    );

    expect(days.map(({ day, seconds, listeningSeconds }) => [day, seconds, listeningSeconds])).toEqual([
      ['2026-02-27', 1200, 0],
      ['2026-03-02', 960, 600],
      ['2026-03-04', 1800, 0],
      ['2026-03-05', 900, 0],
      ['2026-03-09', 0, 0],
    ]);
    expect(months).toEqual([
      {
        month: '2026-02',
        seconds: 1200,
        readingSeconds: 1200,
        listeningSeconds: 0,
        daysRead: 1,
        books: 1,
        finished: 0,
        highlights: 0,
        devices: [{ device: 'web', seconds: 1200 }],
        longestDay: { day: '2026-02-27', seconds: 1200 },
      },
      {
        month: '2026-03',
        seconds: 3660,
        readingSeconds: 1260,
        listeningSeconds: 600,
        // A day of removed books alone was read on; a day with only a finish was not.
        daysRead: 3,
        books: 2,
        finished: 3,
        highlights: 7,
        devices: [
          { device: 'ios', seconds: 1500 },
          { device: 'web', seconds: 300 },
          { device: 'kobo', seconds: 60 },
        ],
        longestDay: { day: '2026-03-04', seconds: 1800 },
      },
    ]);
  });

  it('counts linked editions as one book of the month', () => {
    const [month] = buildTimelineCalendar(
      [group('2026-03-02', 600, { workKey: 'g7' }), group('2026-03-03', 600, { bookId: 2, workKey: 'g7' })],
      [],
      new Map(),
    ).months;
    expect(month!.books).toBe(1);
  });

  it('keeps the earlier of two equally long days as the longest', () => {
    const [month] = buildTimelineCalendar([group('2026-03-09', 600), group('2026-03-02', 600)], [], new Map()).months;
    expect(month!.longestDay).toEqual({ day: '2026-03-02', seconds: 600 });
  });

  it('gives a month with nothing but a note its entry, without a day read', () => {
    const { days, months } = buildTimelineCalendar([], [note('journal', '2026-03-02')], new Map());
    expect(days).toEqual([{ day: '2026-03-02', seconds: 0, listeningSeconds: 0, lines: 1 }]);
    expect(months).toEqual([expect.objectContaining({ month: '2026-03', seconds: 0, daysRead: 0, books: 0, longestDay: null, devices: [] })]);
    expect(buildTimelineCalendar([], [], new Map())).toEqual({ days: [], months: [] });
  });

  describe('lines', () => {
    const DAY = '2026-03-02';

    it('take one per edition and medium, and one for all that were only opened', () => {
      expect(linesOf([group(DAY, 600), group(DAY, 600, { device: 'ios' }), group(DAY, 600, { medium: 'listening' })])).toBe(2);
      expect(linesOf([group(DAY, 600), group(DAY, 59, { bookId: 2 }), group(DAY, 10, { bookId: 3 })])).toBe(2);
    });

    it('stop at ten and the line that says more on a busy day', () => {
      const books = (count: number) => Array.from({ length: count }, (_, index) => group(DAY, 600, { bookId: index + 1 }));
      expect(linesOf(books(12))).toBe(12);
      expect(linesOf(books(13))).toBe(11);
    });

    it('leave milestones and highlights to the rows when there are any', () => {
      const notes = [note('completed', DAY, 2), note('started', DAY), note('highlight', DAY, 9)];
      expect(linesOf([group(DAY, 600)], notes)).toBe(1);
      expect(linesOf([], notes)).toBe(4);
    });

    it('fold more than three endings or starts into one', () => {
      expect(linesOf([], [note('completed', DAY, 2), note('stopped', DAY, 1)])).toBe(3);
      expect(linesOf([], [note('completed', DAY, 2), note('stopped', DAY, 2), note('started', DAY, 14)])).toBe(2);
    });

    it('add journal entries, achievements as one, and the time of removed books', () => {
      expect(linesOf([group(DAY, 600)], [note('journal', DAY, 2), note('achievement', DAY, 20)], new Map([[DAY, 300]]))).toBe(5);
    });
  });
});
