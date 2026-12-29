import { BadRequestException } from '@nestjs/common';

import type { RequestUser } from '../../common/types/request-user';
import type { ReadingTimelineDaysDto, ReadingTimelineFilterDto } from './dto/reading-timeline-query.dto';
import type { ReadingTimelineRepository } from './reading-timeline.repository';
import { ReadingTimelineService } from './reading-timeline.service';
import type { TimelineRows, TimelineSessionRow } from './timeline-days';

const NO_FILTERS = { includeTagIds: [], includeGenreIds: [], excludeTagIds: [], excludeGenreIds: [] };
const ZONE = 'America/New_York';

function reader(settings: Record<string, unknown> = {}, fields: Partial<RequestUser> = {}): RequestUser {
  return { id: 7, isSuperuser: false, settings: { timezone: ZONE, ...settings }, contentFilters: NO_FILTERS, ...fields } as unknown as RequestUser;
}

const hiding = (...libraryIds: number[]) => ({ libraryVisibility: { hidden: { stats: libraryIds } } });
const EMPTY: TimelineRows = { sessions: [], reads: [], highlights: [], journal: [], achievements: [], removedSeconds: new Map() };

function session(id: number, startedAt: string, minutes: number): TimelineSessionRow {
  const start = new Date(startedAt);
  return {
    id,
    bookId: id,
    workKey: `b${id}`,
    format: 'EPUB',
    source: 'web',
    sessionType: 'read',
    startedAt: start,
    endedAt: new Date(start.getTime() + minutes * 60_000),
    durationSeconds: minutes * 60,
    progressDelta: null,
    endProgress: null,
  };
}

function setup(options: { visible?: number[] | null; days?: string[]; rows?: Partial<TimelineRows>; rebuilding?: number } = {}) {
  const visible = options.visible === undefined ? [1, 2, 3] : options.visible;
  const libraryScope = {
    visibleIdsOrAll: vi.fn(() => Promise.resolve(visible)),
    visibleIds: vi.fn(() => Promise.resolve(visible ?? [1, 2, 3, 4])),
  };
  const repo = {
    findTitleBookIds: vi.fn<ReadingTimelineRepository['findTitleBookIds']>((bookId) => Promise.resolve([bookId, bookId + 1])),
    findSearchBookIds: vi.fn<ReadingTimelineRepository['findSearchBookIds']>(() => Promise.resolve([5, 6])),
    nextDays: vi.fn<ReadingTimelineRepository['nextDays']>(() => Promise.resolve(options.days ?? [])),
    loadRange: vi.fn<ReadingTimelineRepository['loadRange']>(() => Promise.resolve({ ...EMPTY, ...options.rows })),
    findCalendarGroups: vi.fn<ReadingTimelineRepository['findCalendarGroups']>(() =>
      Promise.resolve([{ day: '2026-03-10', bookId: 1, workKey: 'b1', medium: 'reading', device: 'web', seconds: 600 }]),
    ),
    findCalendarNotes: vi.fn<ReadingTimelineRepository['findCalendarNotes']>(() => Promise.resolve([])),
    findRemovedSeconds: vi.fn<ReadingTimelineRepository['findRemovedSeconds']>(() => Promise.resolve(new Map([['2026-03-11', 900]]))),
    findBooks: vi.fn((ids: number[]) => Promise.resolve(ids.map((id) => ({ id })))),
  };
  const statistics = { isRebuildingDailyStats: vi.fn((userId: number) => userId === options.rebuilding) };
  const service = new ReadingTimelineService(repo as never, libraryScope as never, statistics as never);
  const scopeOf = async (user: RequestUser, filter: ReadingTimelineFilterDto = {}) => {
    await service.days(user, filter);
    return repo.nextDays.mock.lastCall![0];
  };
  return { service, repo, scopeOf };
}

describe('ReadingTimelineService scope', () => {
  it('shows a reader everything they may see, in their own time zone', async () => {
    const { scopeOf } = setup();
    expect(await scopeOf(reader())).toEqual({
      userId: 7,
      timeZone: ZONE,
      libraryIds: [1, 2, 3],
      contentFilters: undefined,
      search: null,
      searchBookIds: null,
      bookIds: null,
      medium: null,
      device: null,
      notes: true,
      achievements: true,
      removed: true,
    });
    expect(await scopeOf(reader({ timezone: 'Mars/Olympus' }))).toMatchObject({ timeZone: 'UTC' });
  });

  it('has no library list for someone who sees every library', async () => {
    const { scopeOf } = setup({ visible: null });
    expect(await scopeOf(reader())).toMatchObject({ libraryIds: null });
    expect(await scopeOf(reader(), { libraryId: 9 })).toMatchObject({ libraryIds: [9] });
  });

  it('leaves out a library hidden from Statistics, unless it is asked for or one title is shown', async () => {
    const { scopeOf } = setup();
    const user = reader(hiding(2));
    expect(await scopeOf(user)).toMatchObject({ libraryIds: [1, 3] });
    expect(await scopeOf(user, { search: 'owl' })).toMatchObject({ libraryIds: [1, 3] });
    expect(await scopeOf(user, { libraryId: 2 })).toMatchObject({ libraryIds: [2] });
    expect(await scopeOf(user, { bookId: 40 })).toMatchObject({ libraryIds: [1, 2, 3], bookIds: [40, 41] });
  });

  it('answers with nothing for a library the reader cannot see', async () => {
    const { scopeOf } = setup();
    expect(await scopeOf(reader(), { libraryId: 9 })).toMatchObject({ libraryIds: [] });
    expect(await scopeOf(reader(), { libraryId: 9, bookId: 40 })).toMatchObject({ libraryIds: [] });
  });

  it('looks a search up among the reader’s own books', async () => {
    const { scopeOf, repo } = setup();
    expect(await scopeOf(reader(), { search: 'owl' })).toMatchObject({ search: 'owl', searchBookIds: [5, 6], bookIds: null });
    expect(repo.findSearchBookIds).toHaveBeenCalledWith(7, 'owl');
  });

  it('never tells a restricted account that a removed or blocked book was read', async () => {
    const { scopeOf, service, repo } = setup();
    const contentFilters = { ...NO_FILTERS, excludeGenreIds: [4] };
    const restricted = reader({}, { contentFilters });
    for (const filter of [{}, { libraryId: 1 }, { bookId: 40 }])
      expect(await scopeOf(restricted, filter)).toMatchObject({ contentFilters, removed: false });
    await service.calendar(restricted, {});
    expect(repo.findRemovedSeconds).not.toHaveBeenCalled();
    expect(await scopeOf(reader({}, { contentFilters, isSuperuser: true }))).toMatchObject({ contentFilters: undefined, removed: true });
  });

  it('says nothing was removed while the days are being cut in another time zone', async () => {
    expect(await setup({ rebuilding: 7 }).scopeOf(reader())).toMatchObject({ removed: false });
    expect(await setup({ rebuilding: 8 }).scopeOf(reader())).toMatchObject({ removed: true });
  });

  it('leaves achievements out once they are switched off or anything narrows the page', async () => {
    const { scopeOf } = setup();
    expect(await scopeOf(reader({ achievementPreferences: { enabled: false } }))).toMatchObject({ achievements: false, notes: true });
    expect(await scopeOf(reader({ achievementPreferences: { enabled: true } }))).toMatchObject({ achievements: true });
    for (const filter of [{ libraryId: 1 }, { search: 'owl' }, { bookId: 40 }, { medium: 'reading' as const }, { device: 'ios' as const }]) {
      expect(await scopeOf(reader(), filter), JSON.stringify(filter)).toMatchObject({ achievements: false });
    }
  });

  it('hides milestones, highlights and journal under a device or medium only', async () => {
    const { scopeOf } = setup();
    expect(await scopeOf(reader(), { medium: 'listening' })).toMatchObject({ medium: 'listening', notes: false });
    expect(await scopeOf(reader(), { device: 'unknown' })).toMatchObject({ device: 'unknown', notes: false });
    for (const filter of [{ libraryId: 1 }, { search: 'owl' }, { bookId: 40 }])
      expect(await scopeOf(reader(), filter)).toMatchObject({ notes: true });
  });

  it('counts the time of removed books only while whole libraries are shown', async () => {
    const { scopeOf } = setup();
    expect(await scopeOf(reader(), { libraryId: 1 })).toMatchObject({ removed: true });
    for (const filter of [{ search: 'owl' }, { bookId: 40 }, { medium: 'reading' as const }, { device: 'ios' as const }]) {
      expect(await scopeOf(reader(), filter), JSON.stringify(filter)).toMatchObject({ removed: false });
    }
  });
});

describe('ReadingTimelineService days', () => {
  const ranges = async (query: ReadingTimelineDaysDto, days: string[]) => {
    const { service, repo } = setup({ days });
    const page = await service.days(reader(), query);
    return { nextCursor: page.nextCursor, range: repo.loadRange.mock.lastCall![1], asked: repo.nextDays.mock.lastCall!.slice(1) };
  };

  it('asks for one day more than it needs, and starts with the newest', async () => {
    expect((await ranges({}, [])).asked).toEqual(['newest', null, 15]);
    expect((await ranges({ order: 'oldest', cursor: '2026-03-10', limit: 31 }, [])).asked).toEqual(['oldest', '2026-03-10', 32]);
  });

  it('covers every day between the cursor and the last one found, newest first', async () => {
    const found = ['2026-03-10', '2026-03-07', '2026-03-01'];
    expect(await ranges({ limit: 2 }, found)).toMatchObject({ nextCursor: '2026-03-07', range: { from: '2026-03-07', to: null } });
    expect(await ranges({ limit: 2, cursor: '2026-03-20' }, found)).toMatchObject({
      nextCursor: '2026-03-07',
      range: { from: '2026-03-07', to: '2026-03-19' },
    });
    expect(await ranges({ limit: 3, cursor: '2026-03-20' }, found)).toMatchObject({ nextCursor: null, range: { from: null, to: '2026-03-19' } });
  });

  it('covers every day between the cursor and the last one found, oldest first', async () => {
    const found = ['2026-02-28', '2026-03-07', '2026-03-10'];
    expect(await ranges({ order: 'oldest', limit: 2 }, found)).toMatchObject({ nextCursor: '2026-03-07', range: { from: null, to: '2026-03-07' } });
    expect(await ranges({ order: 'oldest', limit: 2, cursor: '2026-02-27' }, found)).toMatchObject({
      nextCursor: '2026-03-07',
      range: { from: '2026-02-28', to: '2026-03-07' },
    });
    expect(await ranges({ order: 'oldest', limit: 3, cursor: '2026-02-28' }, found)).toMatchObject({
      nextCursor: null,
      range: { from: '2026-03-01', to: null },
    });
  });

  it('answers with an empty last page for a reader without any history', async () => {
    const { service } = setup();
    expect(await service.days(reader(), {})).toEqual({ timezone: ZONE, days: [], books: [], nextCursor: null });
  });

  it('names every book of the page once, those of the sittings left out included', async () => {
    const busy = Array.from({ length: 13 }, (_, index) => session(index + 1, `2026-03-10T${String(index + 6).padStart(2, '0')}:00:00Z`, 20));
    const { service, repo } = setup({
      rows: {
        sessions: [...busy, { ...session(20, '2026-03-10T19:30:00Z', 0), endedAt: new Date('2026-03-10T19:30:30Z'), durationSeconds: 30 }],
        reads: [
          {
            attemptId: 1,
            bookId: 30,
            workKey: 'b30',
            title: 'Kept',
            startedOn: '2026-03-10',
            endedOn: null,
            outcome: null,
            rating: null,
            earlierReads: 0,
          },
          {
            attemptId: 2,
            bookId: null,
            workKey: 'r2',
            title: 'Gone',
            startedOn: '2026-03-10',
            endedOn: null,
            outcome: null,
            rating: null,
            earlierReads: 0,
          },
        ],
        highlights: [
          {
            id: 1,
            bookId: 31,
            workKey: 'b31',
            day: '2026-03-10',
            text: 'x',
            note: null,
            color: 'yellow',
            createdAt: '2026-03-10T09:00:00.000Z',
            bookDayCount: 1,
          },
        ],
        journal: [{ id: 1, bookId: 32, body: 'x', createdAt: '2026-03-10T09:00:00.000Z', day: '2026-03-10' }],
      },
    });
    const page = await service.days(reader(), {});
    expect(page.days[0]!.sittings).toHaveLength(10);
    const asked = repo.findBooks.mock.lastCall![0];
    expect(asked.toSorted((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 20, 30, 31, 32]);
    expect(page.books).toHaveLength(asked.length);
  });

  it.each(['2026-02-30', '2026-13-01', '0000-01-01', '9999-12-31', 'today'])('refuses %s as a cursor and as a day', async (value) => {
    const { service, repo } = setup();
    await expect(service.days(reader(), { cursor: value })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.day(reader(), value, {})).rejects.toBeInstanceOf(BadRequestException);
    expect(repo.loadRange).not.toHaveBeenCalled();
  });
});

describe('ReadingTimelineService day', () => {
  it('sends the one day whole, in the order asked for', async () => {
    const sessions = Array.from({ length: 13 }, (_, index) => session(index + 1, `2026-03-10T${String(index + 6).padStart(2, '0')}:00:00Z`, 20));
    const { service, repo } = setup({ rows: { sessions } });
    const newest = await service.day(reader(), '2026-03-10', {});
    expect(repo.loadRange.mock.lastCall![1]).toEqual({ from: '2026-03-10', to: '2026-03-10' });
    expect(newest.day).toMatchObject({ day: '2026-03-10', more: null });
    expect(newest.day!.sittings.map((sitting) => sitting.bookId)).toEqual(sessions.map((row) => row.bookId).reverse());
    const oldest = await service.day(reader(), '2026-03-10', { order: 'oldest' });
    expect(oldest.day!.sittings[0]!.bookId).toBe(1);
  });

  it('is null when nothing is left on it', async () => {
    const { service } = setup();
    expect(await service.day(reader(), '2026-03-10', {})).toEqual({ timezone: ZONE, day: null, books: [] });
  });
});

describe('ReadingTimelineService calendar', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('adds up all time, with the reader’s own today and the time of removed books', async () => {
    vi.useFakeTimers({ now: new Date('2026-03-12T02:00:00Z') });
    const { service, repo } = setup();
    const calendar = await service.calendar(reader(), {});
    expect(calendar).toMatchObject({ timezone: ZONE, timezoneSet: true, today: '2026-03-11' });
    expect(calendar.days.map((day) => [day.day, day.seconds])).toEqual([
      ['2026-03-10', 600],
      ['2026-03-11', 900],
    ]);
    expect(repo.findCalendarGroups).toHaveBeenCalledWith(expect.anything(), { from: null, to: null });
    expect(repo.findRemovedSeconds.mock.lastCall![2]).toEqual(new Map([['2026-03-10', 600]]));
  });

  it('says when days are only counted in UTC', async () => {
    const { service } = setup();
    for (const timezone of [undefined, '', '  ', 'Mars/Olympus', 5]) {
      expect(await service.calendar(reader({ timezone }), {}), String(timezone)).toMatchObject({ timezone: 'UTC', timezoneSet: false });
    }
    expect(await service.calendar(reader({ timezone: 'UTC' }), {})).toMatchObject({ timezone: 'UTC', timezoneSet: true });
  });
});
