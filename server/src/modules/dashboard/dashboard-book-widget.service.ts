import { Injectable } from '@nestjs/common';
import type {
  ChallengeBook,
  ChallengeType,
  CurrentlyReadingWidgetData,
  MonthlyChallengeWidgetData,
  PickForMeBook,
  PickForMeWidgetData,
  PickReason,
  ReadStatus,
  ReadingGoalWidgetData,
  ReadingStreakWidgetData,
  TimeToReadBook,
  TimeToReadWidgetData,
  WidgetBook,
  YourAuthorsWidgetData,
  YourSeriesWidgetData,
  YourWeekWidgetData,
} from '@bookorbit/types';

import type { RequestUser } from '../../common/types/request-user';
import { addDateKeyDays } from '../../common/utils/reading-daily-stats.utils';
import { toTimeZoneStartOfDay } from '../../common/utils/timezone.utils';
import { AuthorImageStorageService } from '../authors/author-image-storage.service';
import { BookCoverStore } from '../book-cover-store/book-cover-store.service';
import { LibraryService } from '../library/library.service';
import { SeriesService } from '../series/series.service';
import { ReadingAttemptEventsService } from '../user-book-status/reading-attempt-events.service';
import { UserStatisticsService } from '../user-statistics/user-statistics.service';
import {
  DashboardBookWidgetRepository,
  type AuthorBookRow,
  type AuthorCandidate,
  type UnreadSuggestion,
  type WidgetBookRow,
  type WidgetCandidate,
  type WidgetScope,
} from './dashboard-book-widget.repository';
import { estimateBookSeconds, resolveSecondsPerPage, seededOrder, seriesWindow, takeNewWorks } from './dashboard-book-widget.calculations';
import { DashboardWidgetService } from './dashboard-widget.service';
import { DashboardWidgetSource } from './dashboard-widget-source';
import { DashboardRepository } from './dashboard.repository';

const GOAL_WALL_BOOKS = 60;
/** Thirty-four whole weeks and the one under way, the widest the streak calendar is drawn. */
const STREAK_CALENDAR_DAYS = 53 * 7;
const WEEK_DAYS = 7;
const WEEK_BOOKS_PER_DAY = 3;
const PACE_WINDOW_DAYS = 365;
const CHALLENGE_BOOKS = 8;
const CHALLENGE_SHORT_PAGES = 200;
/** Sittings on offer run to two hours, so a book longer than that can never be finished in one. */
const LONGEST_SITTING_SECONDS = 2 * 60 * 60;
const SITTING_UNREAD_BOOKS = 8;
/** The card lists this many books. */
const SITTING_ROWS = 3;
/** The largest number the length columns hold. */
const ANY_LENGTH = 2_147_483_647;
const SHORT_PICK_SECONDS = 4 * 60 * 60;
const PICKS_PER_REASON = 2;
const MIN_RATING = 4;
const SERIES_SHOWN = 6;
/** Looked at so that a series with one owned book, or one read to the end, can be passed over. */
const SERIES_CANDIDATES = 10;
const SERIES_WINDOW = 16;
const SERIES_SLOT_LIMIT = 600;
const AUTHORS_SHOWN = 5;
const AUTHOR_CANDIDATES = 20;
const AUTHOR_BOOKS = 12;
/** Enough books to fill an author's row; authors with fewer come after those. */
const AUTHOR_FULL_ROW = 4;

const UNREAD: ReadonlySet<ReadStatus | null> = new Set<ReadStatus | null>([null, 'unread', 'want_to_read']);
const IN_PROGRESS: ReadonlySet<ReadStatus | null> = new Set<ReadStatus | null>(['reading', 'rereading', 'on_hold']);

/** The dashboard widgets that answer with the reader's own books, and what the batch adds to the older ones. */
@Injectable()
export class DashboardBookWidgetService extends DashboardWidgetSource {
  constructor(
    private readonly repository: DashboardBookWidgetRepository,
    private readonly shelves: DashboardRepository,
    private readonly widgets: DashboardWidgetService,
    private readonly statistics: UserStatisticsService,
    private readonly series: SeriesService,
    private readonly authorImages: AuthorImageStorageService,
    libraryService: LibraryService,
    readingAttemptEvents: ReadingAttemptEventsService,
    coverStore: BookCoverStore,
  ) {
    super(libraryService, readingAttemptEvents, coverStore);
  }

  async getReadingGoal(user: RequestUser): Promise<ReadingGoalWidgetData> {
    const scope = await this.scope(user, 'stats');
    const [goal, projection, finished] = await Promise.all([
      this.widgets.getReadingGoal(user),
      this.widgets.getYearProjection(user),
      this.widgets.getFinishedThisYearBookIds(user, GOAL_WALL_BOOKS),
    ]);
    const rows = await this.repository.getBooks(scope, finished);
    return { ...goal, projectedBooks: projection.projectedBooks, finishedBooks: await this.covered(finished, rows) };
  }

  async getReadingStreak(user: RequestUser): Promise<ReadingStreakWidgetData> {
    const [streak, days] = await Promise.all([this.widgets.getReadingStreak(user), this.widgets.getReadingDays(user, STREAK_CALENDAR_DAYS)]);
    return { ...streak, startDate: days.startDate, dailyMinutes: days.minutes };
  }

  async getCurrentlyReading(user: RequestUser): Promise<CurrentlyReadingWidgetData> {
    const { books } = await this.widgets.getCurrentlyReading(user);
    const [timeLeft, audioFiles, week] = await Promise.all([
      this.timeLeftByBook(user),
      this.repository.getAudioFiles(books.filter((book) => book.hasAudio).map((book) => book.bookId)),
      this.widgets.getReadingDays(user, WEEK_DAYS),
    ]);
    return {
      books: books.map((book) => {
        const audio = audioFiles.get(book.bookId);
        return {
          ...book,
          audioFileId: audio?.fileId ?? null,
          audioFileFormat: audio?.format ?? null,
          secondsLeft: timeLeft.get(book.bookId) ?? null,
        };
      }),
      dailySeconds: Math.round((week.minutes.reduce((sum, minutes) => sum + minutes, 0) * 60) / WEEK_DAYS),
    };
  }

  async getMonthlyChallenge(user: RequestUser, challenge: MonthlyChallengeWidgetData): Promise<MonthlyChallengeWidgetData> {
    const scope = await this.scope(user, 'stats');
    this.readingAttemptEvents.flushPendingChanges(user.id);
    const key = `challenge-books:${challenge.year}-${challenge.month}:${challenge.challengeType}`;
    const books = await this.staleCache.get(this.cacheOwnerKey(user, scope.libraryIds), key, async () => {
      const bookIds = await this.challengeBookIds(user, scope, challenge.challengeType, `${challenge.year}-${challenge.month}`);
      const [rows, pace, timeLeft] = await Promise.all([
        this.repository.getBooks(scope, bookIds),
        this.secondsPerPage(scope),
        this.timeLeftByBook(user),
      ]);
      return bookIds.flatMap((bookId): ChallengeBook[] => {
        const row = rows.get(bookId);
        if (!row) return [];
        const secondsLeft = timeLeft.get(bookId) ?? (row.progress > 0 ? null : estimateBookSeconds(lengthOf(row), pace));
        return [{ ...row.book, progress: row.progress, secondsLeft }];
      });
    });
    return { ...challenge, books: await this.withCoverVersions(books) };
  }

  /** Books of the reader's that would move this challenge on. */
  private async challengeBookIds(user: RequestUser, scope: WidgetScope, type: ChallengeType, seed: string): Promise<number[]> {
    const unread = (suggestion: UnreadSuggestion) => this.suggest(scope, suggestion, new Set(), CHALLENGE_BOOKS);
    switch (type) {
      case 'short-read':
        return unread({ kind: 'short', maxPages: CHALLENGE_SHORT_PAGES, maxAudioSeconds: 0, seed });
      case 'genre-explorer':
        return unread({ kind: 'new-genre', seed });
      case 'new-author':
        return unread({ kind: 'new-author', seed });
      case 'finish-oldest':
        return this.repository.getOldestOpenBookIds(scope, CHALLENGE_BOOKS);
      case 'streak-builder':
      case 'page-milestone': {
        const open = (await this.widgets.getCurrentlyReading(user)).books.map((book) => book.bookId).slice(0, CHALLENGE_BOOKS);
        if (open.length >= CHALLENGE_BOOKS) return open;
        const waiting = await unread({ kind: 'longest-wait' });
        return [...open, ...waiting].slice(0, CHALLENGE_BOOKS);
      }
    }
  }

  async getTimeToRead(user: RequestUser): Promise<TimeToReadWidgetData> {
    const scope = await this.scope(user, 'shelves');
    const clock = this.readerClock(user);
    this.readingAttemptEvents.flushPendingChanges(user.id);
    const books = await this.liveCache.get(this.cacheOwnerKey(user, scope.libraryIds), this.calendarCacheKey('time-to-read', clock), async () => {
      const [{ books: open }, timeLeft, pace] = await Promise.all([
        this.widgets.getCurrentlyReading(user),
        this.timeLeftByBook(user),
        this.secondsPerPage(scope),
      ]);
      const unread = (maxPages: number, maxAudioSeconds: number) =>
        this.suggest(scope, { kind: 'short', maxPages, maxAudioSeconds, seed: clock.today }, new Set(), SITTING_UNREAD_BOOKS);
      const short = await unread(Math.floor(LONGEST_SITTING_SECONDS / pace), LONGEST_SITTING_SECONDS);
      // With little open and nothing short, longer books fill the list: a sitting still makes a start on them.
      const timed = [...timeLeft.values()].filter(Boolean).length;
      const starts = timed + short.length < SITTING_ROWS ? await unread(ANY_LENGTH, ANY_LENGTH) : [];
      const unreadIds = [...new Set([...short, ...starts])];
      // The card above lists only the latest few, and a book set down near its end is the one a sitting finishes.
      const openIds = [...new Set([...open.map((book) => book.bookId), ...timeLeft.keys()])];
      const rows = await this.repository.getBooks(scope, [...openIds, ...unreadIds]);
      const sitting = (bookId: number, secondsLeft: number | null | undefined): TimeToReadBook[] => {
        const row = rows.get(bookId);
        return row && secondsLeft ? [{ ...row.book, progress: row.progress, secondsLeft }] : [];
      };
      return [
        ...openIds.flatMap((bookId) => sitting(bookId, timeLeft.get(bookId))),
        ...unreadIds.flatMap((bookId) => sitting(bookId, rows.has(bookId) ? estimateBookSeconds(lengthOf(rows.get(bookId)!), pace) : null)),
      ];
    });
    return { books: await this.withCoverVersions(books) };
  }

  async getPickForMe(user: RequestUser): Promise<PickForMeWidgetData> {
    const scope = await this.scope(user, 'shelves');
    const clock = this.readerClock(user);
    this.readingAttemptEvents.flushPendingChanges(user.id);
    const books = await this.staleCache.get(this.cacheOwnerKey(user, scope.libraryIds), this.calendarCacheKey('pick-for-me', clock), async () => {
      const pace = await this.secondsPerPage(scope);
      const taken = new Set<string>();
      const picks: Array<{ bookId: number; reason: PickReason }> = [];
      const add = (reason: PickReason, bookIds: number[]) => picks.push(...bookIds.map((bookId) => ({ bookId, reason })));

      // One after another, because each reason leaves out the works an earlier one took.
      const [upNext, wanted] = await Promise.all([
        this.shelves.findUpNextInSeriesBookIds(scope.libraryIds, user.id, PICKS_PER_REASON, scope.contentFilters),
        this.shelves.findWantToReadBookIds(scope.libraryIds, user.id, PICKS_PER_REASON, scope.contentFilters),
      ]);
      add('next-in-series', upNext);
      add('want-to-read', wanted);
      add('longest-wait', await this.suggest(scope, { kind: 'longest-wait' }, taken, 1));
      add('rated', await this.suggest(scope, { kind: 'rated', minRating: MIN_RATING }, taken, PICKS_PER_REASON));
      const short = {
        kind: 'short',
        maxPages: Math.floor(SHORT_PICK_SECONDS / pace),
        maxAudioSeconds: SHORT_PICK_SECONDS,
        seed: clock.today,
      } as const;
      add('short', await this.suggest(scope, short, taken, PICKS_PER_REASON));

      const rows = await this.repository.getBooks(
        scope,
        picks.map((pick) => pick.bookId),
      );
      const now = Date.now();
      const seen = new Set<number>();
      const described = picks.flatMap(({ bookId, reason }): PickForMeBook[] => {
        const row = rows.get(bookId);
        if (!row || seen.has(bookId)) return [];
        seen.add(bookId);
        return [
          {
            ...row.book,
            ...(row.seriesName === null ? {} : { seriesName: row.seriesName }),
            reason,
            waitingDays: Math.max(0, Math.floor((now - row.addedAt.getTime()) / 86_400_000)),
            rating: row.rating,
            pageCount: row.pageCount,
            secondsTotal: estimateBookSeconds(lengthOf(row), pace),
            seriesIndex: row.seriesIndex,
          },
        ];
      });
      return seededOrder(described, clock.today, (book) => book.bookId);
    });
    return { books: await this.withCoverVersions(books) };
  }

  async getYourWeek(user: RequestUser): Promise<YourWeekWidgetData> {
    const scope = await this.scope(user, 'stats');
    const clock = this.readerClock(user);
    this.readingAttemptEvents.flushPendingChanges(user.id);
    const week = await this.liveCache.get(this.cacheOwnerKey(user, scope.libraryIds), this.calendarCacheKey('your-week', clock), async () => {
      const firstDay = addDateKeyDays(clock.today, -(WEEK_DAYS - 1));
      const [{ minutes }, read] = await Promise.all([
        this.widgets.getReadingDays(user, WEEK_DAYS * 2),
        this.repository.getBooksReadByDay(
          scope,
          toTimeZoneStartOfDay(firstDay, clock.timeZone),
          toTimeZoneStartOfDay(addDateKeyDays(clock.today, 1), clock.timeZone),
          clock.timeZone,
          WEEK_BOOKS_PER_DAY,
        ),
      ]);
      const rows = await this.repository.getBooks(
        scope,
        read.map((row) => row.bookId),
      );
      const total = (days: number[]) => days.reduce((sum, value) => sum + value * 60, 0);
      const thisWeek = minutes.slice(WEEK_DAYS);
      return {
        days: thisWeek.map((value, index) => {
          const date = addDateKeyDays(firstDay, index);
          const bookIds = read.filter((row) => row.day === date).map((row) => row.bookId);
          return { date, seconds: value * 60, books: bookIds.flatMap((bookId) => rows.get(bookId)?.book ?? []) };
        }),
        totalSeconds: total(thisWeek),
        previousSeconds: total(minutes.slice(0, WEEK_DAYS)),
      };
    });

    const versions = await this.coverStore.versionsFor([...new Set(week.days.flatMap((day) => day.books.map((book) => book.bookId)))]);
    return { ...week, days: week.days.map((day) => ({ ...day, books: day.books.map((book) => stamped(book, versions)) })) };
  }

  async getYourSeries(user: RequestUser): Promise<YourSeriesWidgetData> {
    const scope = await this.scope(user, 'series');
    this.readingAttemptEvents.flushPendingChanges(user.id);
    const series = await this.liveCache.get(this.cacheOwnerKey(user, scope.libraryIds), 'your-series', async () => {
      const laddersOf = async (seriesIds: number[]) =>
        (await this.series.findLadders(user, scope.libraryIds, seriesIds, SERIES_SLOT_LIMIT)).filter((entry) => entry.ownedCount > 1);
      const followed = await laddersOf(await this.repository.getActiveSeriesIds(scope, SERIES_CANDIDATES));
      // Someone who has not read in a series yet still owns some; the fullest ones stand in.
      const ladders = followed.length > 0 ? followed : await laddersOf(await this.repository.getLargestSeriesIds(scope, SERIES_CANDIDATES));
      const chosen = [...ladders.filter((entry) => entry.nextBookId !== null), ...ladders.filter((entry) => entry.nextBookId === null)].slice(
        0,
        SERIES_SHOWN,
      );
      const windows = chosen.map((entry) =>
        seriesWindow(entry.slots, (slot) => slot.bookId !== null && slot.bookId === entry.nextBookId, SERIES_WINDOW),
      );
      const rows = await this.repository.getBooks(
        scope,
        windows.flat().flatMap((slot) => slot.bookId ?? []),
      );
      return chosen.map((entry, index) => {
        const current = entry.nextBookId === null ? undefined : rows.get(entry.nextBookId);
        return {
          seriesId: entry.seriesId,
          name: entry.name,
          unit: entry.unit,
          slots: windows[index]!.map((slot) => {
            const row = slot.bookId === null ? undefined : rows.get(slot.bookId);
            return {
              seriesIndex: slot.index === null ? (row?.seriesIndex ?? null) : String(slot.index),
              book: row ? { ...row.book, progress: finishedProgress(row) } : null,
            };
          }),
          currentBookId: entry.nextBookId,
          currentStarted: current !== undefined && IN_PROGRESS.has(current.status),
          finishedCount: entry.finishedCount,
          ownedCount: entry.ownedCount,
          missingCount: entry.missingCount,
        };
      });
    });

    const versions = await this.coverStore.versionsFor(series.flatMap((entry) => entry.slots.flatMap((slot) => slot.book?.bookId ?? [])));
    return {
      series: series.map((entry) => ({
        ...entry,
        slots: entry.slots.map((slot) => (slot.book ? { ...slot, book: stamped(slot.book, versions) } : slot)),
      })),
    };
  }

  async getYourAuthors(user: RequestUser): Promise<YourAuthorsWidgetData> {
    const scope = await this.scope(user);
    this.readingAttemptEvents.flushPendingChanges(user.id);
    const authors = await this.staleCache.get(this.cacheOwnerKey(user, scope.libraryIds), 'your-authors', async () => {
      const read = await this.repository.getMostReadAuthors(scope, AUTHOR_CANDIDATES);
      const candidates = read.length > 0 ? read : await this.repository.getMostOwnedAuthors(scope, AUTHOR_CANDIDATES);
      const books = await this.repository.getAuthorBooks(
        scope,
        candidates.map((author) => author.authorId),
      );
      const shelves = candidates.map((author) => ({ author, works: worksOf(author, books) }));
      // A full row and a portrait are what the card draws, so authors who have both go first.
      const rank = ({ author, works }: (typeof shelves)[number]) => (works.length >= AUTHOR_FULL_ROW ? 0 : 2) + (author.hasPhoto ? 0 : 1);
      const chosen = [...shelves].sort((a, b) => rank(a) - rank(b)).slice(0, AUTHORS_SHOWN);
      const rows = await this.repository.getBooks(
        scope,
        chosen.flatMap((shelf) => shelf.works.slice(0, AUTHOR_BOOKS).map((work) => work.bookId)),
      );
      return chosen.map(({ author, works }) => ({
        ...author,
        bookCount: works.length,
        unreadCount: works.filter((work) => UNREAD.has(work.status)).length,
        books: works.slice(0, AUTHOR_BOOKS).flatMap((work) => {
          const row = rows.get(work.bookId);
          return row ? [{ ...row.book, progress: finishedProgress(row), unread: UNREAD.has(work.status) }] : [];
        }),
      }));
    });

    const versions = await this.coverStore.versionsFor(authors.flatMap((author) => author.books.map((book) => book.bookId)));
    return {
      authors: await Promise.all(
        authors.map(async ({ hasPhoto, ...author }) => ({
          ...author,
          imageUrl: hasPhoto ? await this.authorImages.getThumbnailUrlIfExists(author.authorId) : null,
          books: author.books.map((book) => stamped(book, versions)),
        })),
      ),
    };
  }

  private async scope(user: RequestUser, place?: 'stats' | 'shelves' | 'series'): Promise<WidgetScope> {
    return { userId: user.id, libraryIds: await this.getLibraryIds(user, place), contentFilters: this.getContentFilters(user) };
  }

  /** Time left in each open book, as the Statistics page gives it, so the two never disagree. */
  async timeLeftByBook(user: RequestUser): Promise<Map<number, number | null>> {
    const { books } = await this.statistics.getNightstand(user, {});
    return new Map(books.map((book) => [book.bookId, book.timeLeftSeconds]));
  }

  private async secondsPerPage(scope: WidgetScope): Promise<number> {
    const since = new Date(Date.now() - PACE_WINDOW_DAYS * 86_400_000);
    return resolveSecondsPerPage(await this.repository.getSecondsPerPage(scope, since));
  }

  private async suggest(scope: WidgetScope, suggestion: UnreadSuggestion, taken: Set<string>, limit: number): Promise<number[]> {
    // Two editions of a work are two candidates, so more are read than are wanted.
    const candidates: WidgetCandidate[] = await this.repository.getUnreadSuggestions(scope, suggestion, limit * 2 + taken.size);
    return takeNewWorks(candidates, taken, limit).map((candidate) => candidate.bookId);
  }

  private covered(bookIds: readonly number[], rows: ReadonlyMap<number, WidgetBookRow>): Promise<WidgetBook[]> {
    return this.withCoverVersions(bookIds.flatMap((bookId) => rows.get(bookId)?.book ?? []));
  }
}

function stamped<T extends { bookId: number }>(book: T, versions: ReadonlyMap<number, string>): T & { coverVersion?: string } {
  const coverVersion = versions.get(book.bookId);
  return coverVersion === undefined ? book : { ...book, coverVersion };
}

function lengthOf(row: WidgetBookRow) {
  return { fileFormat: row.book.fileFormat, pageCount: row.pageCount, durationSeconds: row.durationSeconds };
}

/** A book marked read by hand has no position of its own, but it is at its end. */
function finishedProgress(row: WidgetBookRow): number {
  return row.status === 'read' || row.status === 'skimmed' ? 100 : row.progress;
}

/** An author's books once per work, the unread first and the furthest opened edition standing for its work. */
function worksOf(author: AuthorCandidate, books: readonly AuthorBookRow[]): AuthorBookRow[] {
  const byWork = new Map<string, AuthorBookRow>();
  for (const book of books) {
    if (book.authorId !== author.authorId) continue;
    const held = byWork.get(book.workKey);
    if (!held || (UNREAD.has(held.status) && !UNREAD.has(book.status))) byWork.set(book.workKey, book);
  }
  const rank = (book: AuthorBookRow) => (UNREAD.has(book.status) ? 0 : IN_PROGRESS.has(book.status) ? 1 : 2);
  return [...byWork.values()].sort((a, b) => rank(a) - rank(b));
}
