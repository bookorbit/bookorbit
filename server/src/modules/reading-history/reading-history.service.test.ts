import { BadRequestException, NotFoundException } from '@nestjs/common';

import type { RequestUser } from '../../common/types/request-user';
import { ReadingHistoryService } from './reading-history.service';

const CAWPILE = { variant: 'fiction' as const, scores: { c: 9, a: 8, w: 9, p: 7, i: 8, l: 8, e: 10 } };
const CAWPILE_RATING = { ...CAWPILE, score: 8.4 };

const user = {
  id: 7,
  isSuperuser: false,
  settings: { timezone: 'Asia/Kolkata', dashboardConfig: { readingGoal: 12 } },
  contentFilters: { includeTagIds: [], includeGenreIds: [], excludeTagIds: [], excludeGenreIds: [] },
} as unknown as RequestUser;

function setup({ visible = [1, 2] }: { visible?: number[] | null } = {}) {
  const libraryScope = { visibleIdsOrAll: vi.fn(() => Promise.resolve(visible)) };
  const repo = {
    list: vi.fn(() => Promise.resolve([])),
    count: vi.fn(() => Promise.resolve(0)),
    months: vi.fn(() => Promise.resolve([])),
    totals: vi.fn(() =>
      Promise.resolve({
        reads: 14,
        books: 12,
        rereads: 2,
        pages: 3000,
        averageRating: 4.5 as number | null,
        ratedReads: 2,
        notCounted: 1,
        outcomes: { completed: 14, skimmed: 1, abandoned: 0 },
      }),
    ),
    readingTimeTotal: vi.fn(() => Promise.resolve({ seconds: 3600, days: 4 })),
    completedByMonth: vi.fn(() => Promise.resolve([{ month: 2, reads: 9, rereads: 1 }])),
    readingTimeByMonth: vi.fn(() => Promise.resolve([{ month: 2, seconds: 1800, days: 2 }])),
    records: vi.fn(() => Promise.resolve({ longestBook: null, longestRead: null, fastest: null, mostReread: null })),
    formats: vi.fn(() => Promise.resolve([])),
    sources: vi.fn(() => Promise.resolve([])),
    years: vi.fn(() => Promise.resolve({ years: [{ year: 2026, reads: 14 }], undated: 3 })),
    goalMetOn: vi.fn(() => Promise.resolve('2026-05-02')),
    findOwnedRead: vi.fn(),
    setReadRating: vi.fn(() => Promise.resolve(undefined)),
    clearReadCawpile: vi.fn(() => Promise.resolve(undefined)),
    marks: vi.fn(() => Promise.resolve({ highlights: [], highlightCount: 4, journal: [], journalCount: 1 })),
  };
  const bookService = { bulkSetRating: vi.fn(() => Promise.resolve(undefined)), bulkClearCawpile: vi.fn(() => Promise.resolve(undefined)) };
  const events = { on: vi.fn(), removeListener: vi.fn() };
  const service = new ReadingHistoryService(repo as never, bookService as never, events as never, libraryScope as never);
  return { service, repo, bookService };
}

describe('ReadingHistoryService', () => {
  it('lists finished reads in the reader zone, completed only unless asked, and lays out months on the first page', async () => {
    const { service, repo } = setup();
    await service.list(user, { year: 2026, quarter: 4 });
    const [scope, filter, offset, limit] = repo.list.mock.calls[0] as unknown as [
      { timeZone: string; libraryIds: number[] },
      { period: unknown; outcomes: string[]; sort: string },
      number,
      number,
    ];
    expect(scope).toMatchObject({ userId: 7, libraryIds: [1, 2], timeZone: 'Asia/Kolkata' });
    expect(filter).toMatchObject({ period: { from: '2026-10-01', until: '2027-01-01' }, outcomes: ['completed'], sort: 'newest' });
    expect([offset, limit]).toEqual([0, 100]);
    expect(repo.months).toHaveBeenCalledTimes(1);

    await service.list(user, { offset: 100, outcomes: ['abandoned', 'abandoned', 'completed'] });
    expect(repo.months).toHaveBeenCalledTimes(1);
    expect((repo.list.mock.calls[1] as unknown as [unknown, { period: unknown; outcomes: string[] }])[1]).toMatchObject({
      period: { from: null, until: null },
      outcomes: ['abandoned', 'completed'],
    });
  });

  it('bounds a quarter by its months and refuses a quarter without a year', async () => {
    const { service, repo } = setup();
    await service.list(user, { year: 2026, quarter: 2 });
    expect((repo.list.mock.calls[0] as unknown as [unknown, { period: unknown }])[1].period).toEqual({ from: '2026-04-01', until: '2026-07-01' });
    await expect(service.list(user, { quarter: 2 })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('builds a year summary with every month, the goal and the day it was met', async () => {
    const { service } = setup();
    const summary = await service.summary(user, { year: 2026 });
    expect(summary.months).toHaveLength(12);
    expect(summary.months[1]).toEqual({ month: 2, reads: 9, rereads: 1, seconds: 1800 });
    expect(summary.goal).toEqual({ target: 12, reached: 14, metOn: '2026-05-02' });
    expect(summary).toMatchObject({ reads: 14, seconds: 3600, daysRead: 4, undatedReads: 3 });
  });

  it('measures a quarter against the whole year goal', async () => {
    const { service, repo } = setup();
    repo.totals.mockResolvedValueOnce({
      reads: 3,
      books: 3,
      rereads: 0,
      pages: 0,
      averageRating: null,
      ratedReads: 0,
      notCounted: 0,
      outcomes: { completed: 3, skimmed: 0, abandoned: 0 },
    });
    const summary = await service.summary(user, { year: 2026, quarter: 1 });
    expect(summary.months).toHaveLength(12);
    expect(repo.completedByMonth).toHaveBeenLastCalledWith(expect.anything(), { from: '2026-01-01', until: '2027-01-01' });
    expect(summary.goal?.reached).toBe(14);
  });

  describe('one library', () => {
    const scopeOf = (call: unknown[] | undefined) => call?.[0] as { libraryIds: number[] | null };

    it('narrows the list and every number, and leaves the goal out, which counts all libraries', async () => {
      const { service, repo } = setup();
      await service.list(user, { libraryId: 2 });
      const summary = await service.summary(user, { year: 2026, libraryId: 2 });
      for (const mock of [
        repo.list,
        repo.count,
        repo.months,
        repo.totals,
        repo.readingTimeTotal,
        repo.records,
        repo.formats,
        repo.sources,
        repo.years,
      ]) {
        expect(scopeOf(mock.mock.calls[0]).libraryIds).toEqual([2]);
      }
      expect(summary.goal).toBeNull();
      expect(repo.goalMetOn).not.toHaveBeenCalled();
    });

    it('answers nothing for a library the reader cannot open, and any library for someone who sees all', async () => {
      const { service, repo } = setup();
      await service.list(user, { libraryId: 9 });
      expect(scopeOf(repo.list.mock.calls[0]).libraryIds).toEqual([]);

      const all = setup({ visible: null });
      await all.service.list({ ...user, isSuperuser: true } as RequestUser, { libraryId: 9 });
      expect(scopeOf(all.repo.list.mock.calls[0]).libraryIds).toEqual([9]);
    });

    it('keeps the summary of one library apart from the one of all, also when that is the only one', async () => {
      const { service, repo } = setup({ visible: [2] });
      expect((await service.summary(user, { year: 2026 })).goal).not.toBeNull();
      expect((await service.summary(user, { year: 2026, libraryId: 2 })).goal).toBeNull();
      expect(repo.totals).toHaveBeenCalledTimes(2);
    });
  });

  it('rates the book too when the read is its latest finish', async () => {
    const { service, repo, bookService } = setup();
    repo.findOwnedRead.mockResolvedValueOnce({ id: 3, bookId: 40, startedOn: null, endedOn: '2026-01-01', latestCompleted: true });
    expect(await service.setRating(user, 3, 4)).toEqual({ rating: 4, bookRatingChanged: true });
    expect(repo.setReadRating).toHaveBeenCalledWith(7, 3, 4);
    expect(bookService.bulkSetRating).toHaveBeenCalledWith([40], 4, user);
  });

  it('rates an earlier read on its own, and never a deleted book', async () => {
    const { service, repo, bookService } = setup();
    repo.findOwnedRead.mockResolvedValueOnce({ id: 3, bookId: 40, startedOn: null, endedOn: '2025-01-01', latestCompleted: false });
    expect(await service.setRating(user, 3, 2)).toEqual({ rating: 2, bookRatingChanged: false });
    repo.findOwnedRead.mockResolvedValueOnce({ id: 4, bookId: null, startedOn: null, endedOn: '2025-01-01', latestCompleted: true });
    expect(await service.setRating(user, 4, null)).toEqual({ rating: null, bookRatingChanged: false });
    expect(bookService.bulkSetRating).not.toHaveBeenCalled();
  });

  it('answers 404 for a read that is not the reader own', async () => {
    const { service, repo } = setup();
    repo.findOwnedRead.mockResolvedValue(null);
    await expect(service.setRating(user, 99, 5)).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.marks(user, 99)).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.saveCawpile(user, 99, CAWPILE)).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.removeCawpile(user, 99)).rejects.toBeInstanceOf(NotFoundException);
    expect(repo.setReadRating).not.toHaveBeenCalled();
    expect(repo.clearReadCawpile).not.toHaveBeenCalled();
  });

  describe('CAWPILE', () => {
    const latest = { id: 3, bookId: 40, startedOn: null, endedOn: '2026-01-01', latestCompleted: true, rating: 4, ratingExact: null, cawpile: null };
    const earlier = { ...latest, endedOn: '2025-01-01', latestCompleted: false };

    it('a star click keeps the read scores, passes none on, and answers them so the mismatch can be shown', async () => {
      const { service, repo, bookService } = setup();
      repo.findOwnedRead.mockResolvedValueOnce({ ...latest, cawpile: CAWPILE_RATING });
      expect(await service.setRating(user, 3, 2)).toEqual({ rating: 2, bookRatingChanged: true, cawpile: CAWPILE_RATING });
      expect(repo.setReadRating).toHaveBeenCalledWith(7, 3, 2);
      expect(bookService.bulkSetRating).toHaveBeenCalledWith([40], 2, user);

      repo.findOwnedRead.mockResolvedValueOnce({ ...latest, cawpile: CAWPILE_RATING });
      expect(await service.setRating(user, 3, null)).toEqual({ rating: null, bookRatingChanged: true, cawpile: CAWPILE_RATING });
      expect(repo.setReadRating).toHaveBeenLastCalledWith(7, 3, null);
      expect(repo.clearReadCawpile).not.toHaveBeenCalled();
      expect(bookService.bulkClearCawpile).not.toHaveBeenCalled();
    });

    it('saves scores and their stars on the latest finish and on its book, through the star path', async () => {
      const { service, repo, bookService } = setup();
      repo.findOwnedRead.mockResolvedValueOnce(latest);
      expect(await service.saveCawpile(user, 3, CAWPILE)).toEqual({ rating: 4, bookRatingChanged: true, cawpile: CAWPILE_RATING });
      expect(repo.setReadRating).toHaveBeenCalledWith(7, 3, 4, CAWPILE);
      expect(bookService.bulkSetRating).toHaveBeenCalledWith([40], 4, user, CAWPILE);
    });

    it('keeps scores saved on an earlier read, or a read of a deleted book, on that read', async () => {
      const { service, repo, bookService } = setup();
      repo.findOwnedRead.mockResolvedValueOnce(earlier);
      expect(await service.saveCawpile(user, 3, CAWPILE)).toEqual({ rating: 4, bookRatingChanged: false, cawpile: CAWPILE_RATING });
      repo.findOwnedRead.mockResolvedValueOnce({ ...latest, bookId: null });
      expect(await service.saveCawpile(user, 3, CAWPILE)).toMatchObject({ bookRatingChanged: false });
      expect(repo.setReadRating).toHaveBeenCalledTimes(2);
      expect(bookService.bulkSetRating).not.toHaveBeenCalled();
    });

    it('removes scores from the latest finish and its book, keeping the stars and answering them', async () => {
      const { service, repo, bookService } = setup();
      repo.findOwnedRead.mockResolvedValueOnce({ ...latest, rating: 4, ratingExact: 3.5, cawpile: CAWPILE_RATING });
      expect(await service.removeCawpile(user, 3)).toEqual({ rating: 4, ratingExact: 3.5, bookRatingChanged: true, cawpile: null });
      expect(repo.clearReadCawpile).toHaveBeenCalledWith(7, 3);
      expect(bookService.bulkClearCawpile).toHaveBeenCalledWith([40], user);
      expect(repo.setReadRating).not.toHaveBeenCalled();
      expect(bookService.bulkSetRating).not.toHaveBeenCalled();
    });

    it('removes scores from an earlier read alone', async () => {
      const { service, repo, bookService } = setup();
      repo.findOwnedRead.mockResolvedValueOnce({ ...earlier, cawpile: CAWPILE_RATING });
      expect(await service.removeCawpile(user, 3)).toEqual({ rating: 4, bookRatingChanged: false, cawpile: null });
      expect(repo.clearReadCawpile).toHaveBeenCalledWith(7, 3);
      expect(bookService.bulkClearCawpile).not.toHaveBeenCalled();
    });
  });

  it('has no marks for a read of a deleted book or one with no finish date', async () => {
    const { service, repo } = setup();
    repo.findOwnedRead.mockResolvedValueOnce({ id: 5, bookId: null, startedOn: '2026-01-01', endedOn: '2026-01-03', latestCompleted: true });
    expect(await service.marks(user, 5)).toEqual({ highlights: [], highlightCount: 0, journal: [], journalCount: 0 });
    repo.findOwnedRead.mockResolvedValueOnce({ id: 6, bookId: 8, startedOn: '2026-01-01', endedOn: '2026-01-03', latestCompleted: true });
    expect((await service.marks(user, 6)).highlightCount).toBe(4);
    expect(repo.marks).toHaveBeenCalledWith(7, { bookId: 8, startedOn: '2026-01-01', endedOn: '2026-01-03' }, 'Asia/Kolkata', {
      highlights: 3,
      journal: 2,
    });
  });
});
