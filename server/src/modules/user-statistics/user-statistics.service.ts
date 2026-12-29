import { LibraryScopeService } from '../../common/library-scope/library-scope.service';
import { hiddenLibrariesCacheKey, visibleIdsOrAllForPlace } from '../../common/library-visibility/library-visibility';
import { principalCacheKey } from '../../common/types/request-user';
import {
  READING_ATTEMPT_CHANGED,
  ReadingAttemptEventsService,
  type ReadingAttemptChangedPayload,
} from '../user-book-status/reading-attempt-events.service';
import { BadRequestException, ConflictException, Injectable, NotFoundException, OnModuleInit, OnModuleDestroy } from '@nestjs/common';

import type {
  ActivityCalendarResponse,
  ActivityCompletionSpeedBucket,
  ActivityCompletionSpeedResponse,
  ActivityDayDetailResponse,
  ActivityDayPoint,
  ActivityDurationBreakdown,
  ActivityGenreTimeResponse,
  ActivityGoalStatus,
  ActivityMediaBucket,
  ActivityOverviewResponse,
  ActivityPaceDetailResponse,
  ActivityPaceDurationBand,
  ActivitySessionDurationBucket,
  ActivitySessionPatternsResponse,
  ContentFilterRules,
  FinishedBooksResponse,
  GenreHoursResponse,
  NightstandResponse,
  ReadingCalendarDay,
  ReadingCalendarPart,
  ReadingCalendarResponse,
  ReadingDayResponse,
  ReadingDaySession,
  ReadingRhythmResponse,
  ReadingSessionSource,
  ReadingSessionSourceBucket,
  ReadingStatsDevice,
  ReadingStatsPeriod,
  ReadingYearResponse,
  SessionLengthResponse,
  StoppedBooksResponse,
  UserProgressFunnelComparison,
  UserReadingSessionTimeline,
  UserReadingSessionTimelineItem,
  UserStatisticsSummary,
  WhereYouStopResponse,
} from '@bookorbit/types';
import {
  ACTIVITY_MEDIA_BUCKETS,
  READING_SESSION_SOURCE_BUCKETS,
  emptySourceBucketRecord,
  isContentFilterEmpty,
  toReadingSessionSourceBucket,
} from '@bookorbit/types';

import type { RequestUser } from '../../common/types/request-user';
import { StatsCache } from '../../common/cache/stats-cache';
import { addDateKeyDays, getDayRangeForDateKeys, splitReadingSessionByDay } from '../../common/utils/reading-daily-stats.utils';
import { cachedDateTimeFormat, isDateKey, resolveTimeZone, toDateKeyInTimeZone } from '../../common/utils/timezone.utils';
import type { ActivityCalendarQueryDto } from './dto/activity-calendar-query.dto';
import type { ActivityCompletionSpeedQueryDto } from './dto/activity-completion-speed-query.dto';
import type { ActivityDayQueryDto } from './dto/activity-day-query.dto';
import type { ActivityPaceQueryDto } from './dto/activity-pace-query.dto';
import type { ReadingStatsQueryDto } from './dto/reading-stats-query.dto';
import type { StoppedBooksQueryDto } from './dto/stopped-books-query.dto';
import type { UserSessionTimelineQueryDto } from './dto/user-session-timeline-query.dto';
import type { UpdateUserSessionTimelineSessionDto } from './dto/update-user-session-timeline-session.dto';
import type { UserStatisticsFilterQueryDto } from './dto/user-statistics-filter-query.dto';
import {
  GENRE_HOURS_AUTHOR_LIMIT,
  GENRE_HOURS_BOOK_LIMIT,
  GENRE_HOURS_GENRE_LIMIT,
  READING_STATS_FINISHED_PROGRESS,
  SESSION_LENGTH_BUCKETS,
  STALLED_AFTER_DAYS,
  clampPercentage,
  computeReadingStreaks,
  dateKeySpanDays,
  foldGenreHours,
  nightstandTimeLeft,
  readingStatsElapsedEnd,
  resolveReadingStatsPeriod,
  sessionLengthBucket,
  stopStageRange,
  timeWeightedMedian,
} from './reading-stats.utils';
import { UserStatisticsRepository, type ActivitySessionRow } from './user-statistics.repository';

const OVERVIEW_PROGRESS_FUNNEL_DAYS = 365;
const SESSION_TIMELINE_MAX_SESSIONS = 3000;
const USER_STATS_CACHE_TTL_MS = 300_000;
const USER_STATS_CACHE_MAX_ENTRIES = 2_000;
const ACTIVITY_OVERVIEW_DAYS = 365;
const ACTIVITY_DAILY_DAYS = 84;
const ACTIVITY_SESSION_BATCH_SIZE = 2_000;
const hourFormatters = new Map<string, Intl.DateTimeFormat>();
const ACTIVITY_DETAILS_WINDOW_DAYS = 365;
const ACTIVITY_DETAILS_LONG_WINDOW_DAYS = 1825;
const NIGHTSTAND_BOOK_LIMIT = 25;
const USUAL_PACE_DAYS = 365;
const FINISHED_BOOKS_LIMIT = 1_000;
const STOPPED_BOOKS_LIMIT = 50;

@Injectable()
export class UserStatisticsService implements OnModuleInit, OnModuleDestroy {
  /** Readers whose daily totals are being rebuilt, and how many rebuilds of each are running. */
  private readonly rebuilding = new Map<number, number>();
  private readonly cache = new StatsCache({
    ttlMs: USER_STATS_CACHE_TTL_MS,
    maxEntries: USER_STATS_CACHE_MAX_ENTRIES,
  });

  constructor(
    private readonly repo: UserStatisticsRepository,
    private readonly readingAttemptEvents: ReadingAttemptEventsService,
    private readonly libraryScope: LibraryScopeService,
  ) {}

  private readonly onReadingAttemptChanged = ({ userId }: ReadingAttemptChangedPayload): void => {
    if (userId === null) this.cache.clear();
    else this.invalidateUser(userId);
  };

  onModuleInit(): void {
    this.readingAttemptEvents.on(READING_ATTEMPT_CHANGED, this.onReadingAttemptChanged);
  }

  onModuleDestroy(): void {
    this.readingAttemptEvents.removeListener(READING_ATTEMPT_CHANGED, this.onReadingAttemptChanged);
  }

  invalidateUser(userId: number): void {
    this.cache.clearForScope(String(userId));
  }

  private startOfUtcDay(date: Date): Date {
    return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  }

  private startOfUtcIsoWeek(date: Date): Date {
    const start = this.startOfUtcDay(date);
    const day = (start.getUTCDay() + 6) % 7; // Mon=0 ... Sun=6
    start.setUTCDate(start.getUTCDate() - day);
    return start;
  }

  private getUtcIsoWeekYear(date: Date): number {
    const d = this.startOfUtcDay(date);
    const day = (d.getUTCDay() + 6) % 7;
    d.setUTCDate(d.getUTCDate() - day + 3); // Thursday
    return d.getUTCFullYear();
  }

  private getUtcIsoWeek(date: Date): number {
    const d = this.startOfUtcDay(date);
    const day = (d.getUTCDay() + 6) % 7;
    d.setUTCDate(d.getUTCDate() - day + 3); // Thursday
    const firstThursday = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
    const firstDay = (firstThursday.getUTCDay() + 6) % 7;
    firstThursday.setUTCDate(firstThursday.getUTCDate() - firstDay + 3);
    return 1 + Math.round((d.getTime() - firstThursday.getTime()) / 604_800_000);
  }

  private getUtcIsoWeeksInYear(year: number): number {
    return this.getUtcIsoWeek(new Date(Date.UTC(year, 11, 28)));
  }

  private getUtcIsoWeekStart(year: number, week: number): Date {
    const jan4 = new Date(Date.UTC(year, 0, 4));
    const week1Start = this.startOfUtcIsoWeek(jan4);
    const weekStart = new Date(week1Start);
    weekStart.setUTCDate(week1Start.getUTCDate() + (week - 1) * 7);
    return weekStart;
  }

  private sinceDateForDays(days: number): Date {
    const normalized = Number.isFinite(days) ? Math.max(1, Math.floor(days)) : 1;
    const startToday = this.startOfUtcDay(new Date());
    startToday.setUTCDate(startToday.getUTCDate() - (normalized - 1));
    return startToday;
  }

  private formatDayKey(date: Date): string {
    return date.toISOString().slice(0, 10);
  }

  private percentile(sorted: number[], p: number): number | null {
    if (sorted.length === 0) return null;
    if (sorted.length === 1) return Number(sorted[0].toFixed(1));
    const rank = (p / 100) * (sorted.length - 1);
    const low = Math.floor(rank);
    const high = Math.ceil(rank);
    const weight = rank - low;
    const value = sorted[low] * (1 - weight) + sorted[high] * weight;
    return Number(value.toFixed(1));
  }

  private normalizeLibraryIds(libraryIds?: number[]): string {
    return [...(libraryIds ?? [])].sort((a, b) => a - b).join(',');
  }

  private buildUserCacheKey(metric: string, user: RequestUser, params: Record<string, string | number | undefined>): string {
    const scoped: Record<string, string | number | undefined> = {
      ...params,
      hidden: hiddenLibrariesCacheKey(user, 'stats'),
      contentFilters: this.contentFiltersCacheKey(user),
    };
    const pieces = Object.entries(scoped)
      .filter((entry): entry is [string, string | number] => entry[1] !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, value]) => `${key}=${value}`);
    return `${metric}|su=${user.isSuperuser ? 1 : 0}|${pieces.join('|')}`;
  }

  /** Content filters never apply to a superuser. */
  private contentFilters(user: RequestUser): ContentFilterRules | undefined {
    return user.isSuperuser ? undefined : user.contentFilters;
  }

  /** Changes with the account's content filters, so an answer built under other rules is never served. */
  private contentFiltersCacheKey(user: RequestUser): string | undefined {
    const rules = this.contentFilters(user);
    if (!rules || isContentFilterEmpty(rules)) return undefined;
    const lists = [rules.includeTagIds, rules.excludeTagIds, rules.includeGenreIds, rules.excludeGenreIds];
    return [...lists.map((ids) => [...new Set(ids)].sort((a, b) => a - b).join(',')), rules.exemptRequestsFromUserId ?? ''].join(';');
  }

  private statsLibraryIds(user: RequestUser, requestedLibraryIds?: number[]): Promise<number[] | null> {
    return visibleIdsOrAllForPlace(this.libraryScope, user, 'stats', requestedLibraryIds);
  }

  private emptyDuration(): ActivityDurationBreakdown {
    return { totalSeconds: 0, readingSeconds: 0, listeningSeconds: 0 };
  }

  private emptyActivityDay(day: string): ActivityDayPoint {
    return { day, ...this.emptyDuration(), sessionsCount: 0, bySource: emptySourceBucketRecord() };
  }

  private mediaBucket(sessionType: string): ActivityMediaBucket {
    return sessionType === 'tts' || sessionType === 'listen' ? 'listening' : 'reading';
  }

  private addDuration(target: ActivityDurationBreakdown, seconds: number, bucket: ActivityMediaBucket): void {
    target.totalSeconds += seconds;
    if (bucket === 'listening') target.listeningSeconds += seconds;
    else target.readingSeconds += seconds;
  }

  private sumDays(days: ActivityDayPoint[]): ActivityDurationBreakdown {
    return days.reduce<ActivityDurationBreakdown>((total, day) => {
      total.totalSeconds += day.totalSeconds;
      total.readingSeconds += day.readingSeconds;
      total.listeningSeconds += day.listeningSeconds;
      return total;
    }, this.emptyDuration());
  }

  private dateKeys(start: string, endInclusive: string): string[] {
    const keys: string[] = [];
    for (let day = start; day <= endInclusive; day = addDateKeyDays(day, 1)) keys.push(day);
    return keys;
  }

  private weekStart(day: string): string {
    const date = new Date(`${day}T00:00:00Z`);
    const offset = (date.getUTCDay() + 6) % 7;
    return addDateKeyDays(day, -offset);
  }

  private dateKeyDifference(start: string, end: string): number {
    return Math.max(0, Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000));
  }

  private localHour(date: Date, timeZone: string): number {
    const value = cachedDateTimeFormat(
      hourFormatters,
      timeZone,
      () => new Intl.DateTimeFormat('en-US', { timeZone, hour: '2-digit', hourCycle: 'h23' }),
    ).format(date);
    const hour = Number(value);
    return Number.isFinite(hour) ? Math.min(23, Math.max(0, hour)) : 0;
  }

  private async forEachActivitySession(
    userId: number,
    libraryIds: number[] | null,
    start: Date,
    end: Date,
    consume: (row: ActivitySessionRow) => void,
    contentFilters?: ContentFilterRules,
  ): Promise<void> {
    let afterId = 0;
    while (true) {
      const rows = await this.repo.getActivitySessionPage(userId, libraryIds, start, end, afterId, ACTIVITY_SESSION_BATCH_SIZE, contentFilters);
      for (const row of rows) consume(row);
      if (rows.length < ACTIVITY_SESSION_BATCH_SIZE) return;
      afterId = rows[rows.length - 1]!.id;
    }
  }

  private computeStreak(activeDays: Set<string>, today: string): { currentStreak: number; longestStreak: number } {
    const { currentStreak, longestStreak } = computeReadingStreaks(activeDays, today);
    return { currentStreak, longestStreak };
  }

  /** The dashboard's reading goal in books a year, or null when none is set. */
  private readingGoalBooks(user: RequestUser): number | null {
    const value = (user.settings?.dashboardConfig as { readingGoal?: unknown } | undefined)?.readingGoal;
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : null;
  }

  /** The Activity overview's progress funnel: the last 365 UTC days against the 365 before. */
  private async getOverviewProgressFunnel(user: RequestUser, requestedLibraryIds?: number[]): Promise<UserProgressFunnelComparison> {
    const accessibleLibraryIds = await this.statsLibraryIds(user, requestedLibraryIds);
    const currentSince = this.sinceDateForDays(OVERVIEW_PROGRESS_FUNNEL_DAYS);
    const currentUntilExclusive = this.startOfUtcDay(new Date());
    currentUntilExclusive.setUTCDate(currentUntilExclusive.getUTCDate() + 1);
    const previousSince = new Date(currentSince);
    previousSince.setUTCDate(previousSince.getUTCDate() - OVERVIEW_PROGRESS_FUNNEL_DAYS);
    const funnel = (since: Date, untilExclusive: Date) =>
      this.repo.getProgressFunnelInRange(user.id, accessibleLibraryIds, requestedLibraryIds, this.contentFilters(user), since, untilExclusive);
    const [current, previous] = await Promise.all([funnel(currentSince, currentUntilExclusive), funnel(previousSince, currentSince)]);
    return { days: OVERVIEW_PROGRESS_FUNNEL_DAYS, current, previous };
  }

  async getActivityOverview(user: RequestUser, query: UserStatisticsFilterQueryDto): Promise<ActivityOverviewResponse> {
    const timeZone = resolveTimeZone(user.settings?.timezone, 'UTC');
    const today = toDateKeyInTimeZone(new Date(), timeZone);
    const year = Number(today.slice(0, 4));
    const key = this.buildUserCacheKey('activity-overview', user, {
      libraries: this.normalizeLibraryIds(query.libraryIds),
      timeZone,
      today,
    });

    this.readingAttemptEvents.flushPendingChanges(user.id);
    return this.cache.get(String(user.id), principalCacheKey(user, key), async () => {
      const libraryIds = this.repo.resolveActivityLibraryIds(await this.statsLibraryIds(user, query.libraryIds), query.libraryIds);
      const rangeStartDay = addDateKeyDays(today, -(ACTIVITY_OVERVIEW_DAYS - 1));
      const range = getDayRangeForDateKeys([rangeStartDay, today], timeZone)!;
      const byDay = new Map<string, ActivityDayPoint>();
      const hourDurations = Array.from({ length: 24 }, () => this.emptyDuration());
      const hourSessions = Array.from({ length: 24 }, () => 0);
      const hourSources = Array.from({ length: 24 }, () => emptySourceBucketRecord());

      await this.forEachActivitySession(user.id, libraryIds, range.start, range.end, (session) => {
        const media = this.mediaBucket(session.sessionType);
        const source = toReadingSessionSourceBucket(session.source);
        for (const segment of splitReadingSessionByDay(session, timeZone)) {
          if (segment.day < rangeStartDay || segment.day > today) continue;
          const point = byDay.get(segment.day) ?? this.emptyActivityDay(segment.day);
          this.addDuration(point, segment.readingSeconds, media);
          point.sessionsCount += 1;
          point.bySource[source] += segment.readingSeconds;
          byDay.set(segment.day, point);
        }

        const startDay = toDateKeyInTimeZone(session.startedAt, timeZone);
        if (startDay >= rangeStartDay && startDay <= today) {
          const hour = this.localHour(session.startedAt, timeZone);
          this.addDuration(hourDurations[hour]!, session.durationSeconds, media);
          hourSessions[hour]! += 1;
          hourSources[hour]![source] += session.durationSeconds;
        }
      });

      const allDays = this.dateKeys(rangeStartDay, today).map((day) => byDay.get(day) ?? this.emptyActivityDay(day));
      const dailyDays = allDays.slice(-ACTIVITY_DAILY_DAYS);
      const currentYearStart = `${year}-01-01`;
      const currentYearEnd = `${year}-12-31`;
      const calendarDays = this.dateKeys(currentYearStart, currentYearEnd).map((day) => byDay.get(day) ?? this.emptyActivityDay(day));
      const activeDays = new Set(await this.repo.getActivityActiveDays(user.id, libraryIds));
      for (const day of byDay.values()) {
        if (day.totalSeconds > 0) activeDays.add(day.day);
      }
      const streak = this.computeStreak(activeDays, today);

      const [availableYearsRaw, completionRows, funnel, pace] = await Promise.all([
        this.repo.getActivityAvailableYears(user.id, libraryIds, timeZone),
        this.repo.getActivityCompletionTimeline(user.id, libraryIds, this.contentFilters(user)),
        this.getOverviewProgressFunnel(user, query.libraryIds),
        this.repo.getActivityPaceSummary(user.id, libraryIds),
      ]);
      const availableYears = [...new Set([...availableYearsRaw, year])].sort((a, b) => a - b);

      const completionByMonth = new Map(completionRows.map((row) => [`${row.year}-${row.month}`, row.count]));
      const firstCompletion = completionRows[0];
      const completionStartYear = firstCompletion?.year ?? year;
      const completionStartMonth = firstCompletion?.month ?? 1;
      const currentMonth = Number(today.slice(5, 7));
      const completionMonths: Array<{ year: number; month: number; count: number }> = [];
      for (
        let cursorYear = completionStartYear, cursorMonth = completionStartMonth;
        cursorYear < year || (cursorYear === year && cursorMonth <= currentMonth);
      ) {
        completionMonths.push({ year: cursorYear, month: cursorMonth, count: completionByMonth.get(`${cursorYear}-${cursorMonth}`) ?? 0 });
        cursorMonth += 1;
        if (cursorMonth === 13) {
          cursorMonth = 1;
          cursorYear += 1;
        }
      }

      let completedBooks = 0;
      const goalBooks = this.readingGoalBooks(user);
      const goalPoints = Array.from({ length: 12 }, (_, index) => {
        const month = index + 1;
        completedBooks += completionByMonth.get(`${year}-${month}`) ?? 0;
        return {
          month,
          actualCumulative: completedBooks,
          targetCumulative: goalBooks == null ? null : Number(((goalBooks * month) / 12).toFixed(2)),
        };
      });
      const todayUtc = new Date(`${today}T00:00:00Z`);
      const yearStartUtc = new Date(`${year}-01-01T00:00:00Z`);
      const dayOfYear = Math.floor((todayUtc.getTime() - yearStartUtc.getTime()) / 86_400_000) + 1;
      const daysInYear = new Date(Date.UTC(year, 1, 29)).getUTCMonth() === 1 ? 366 : 365;
      const projectedBooks = dayOfYear > 0 ? Number(((completedBooks / dayOfYear) * daysInYear).toFixed(1)) : 0;
      let goalStatus: ActivityGoalStatus | null = null;
      if (goalBooks != null) {
        const delta = completedBooks - (goalBooks * dayOfYear) / daysInYear;
        goalStatus = delta >= 0.5 ? 'ahead' : delta <= -0.5 ? 'behind' : 'on_pace';
      }

      const weekdayOccurrences = Array.from({ length: 7 }, () => 0);
      const weekdayTotals = Array.from({ length: 7 }, () => this.emptyDuration());
      const weekdaySessions = Array.from({ length: 7 }, () => 0);
      const weekdaySources = Array.from({ length: 7 }, () => emptySourceBucketRecord());
      for (const day of allDays) {
        const weekday = new Date(`${day.day}T00:00:00Z`).getUTCDay();
        weekdayOccurrences[weekday]! += 1;
        weekdayTotals[weekday]!.totalSeconds += day.totalSeconds;
        weekdayTotals[weekday]!.readingSeconds += day.readingSeconds;
        weekdayTotals[weekday]!.listeningSeconds += day.listeningSeconds;
        weekdaySessions[weekday]! += day.sessionsCount;
        for (const source of READING_SESSION_SOURCE_BUCKETS) weekdaySources[weekday]![source] += day.bySource[source];
      }
      const weekdays = Array.from({ length: 7 }, (_, dayOfWeek) => {
        const divisor = Math.max(1, weekdayOccurrences[dayOfWeek]!);
        return {
          dayOfWeek,
          averageSeconds: Math.round(weekdayTotals[dayOfWeek]!.totalSeconds / divisor),
          averageReadingSeconds: Math.round(weekdayTotals[dayOfWeek]!.readingSeconds / divisor),
          averageListeningSeconds: Math.round(weekdayTotals[dayOfWeek]!.listeningSeconds / divisor),
          sessionsCount: weekdaySessions[dayOfWeek]!,
          averageBySource: Object.fromEntries(
            READING_SESSION_SOURCE_BUCKETS.map((source) => [source, Math.round(weekdaySources[dayOfWeek]![source] / divisor)]),
          ) as Record<ReadingSessionSourceBucket, number>,
        };
      });
      const hours = Array.from({ length: 24 }, (_, hour) => ({
        hour,
        ...hourDurations[hour]!,
        sessionsCount: hourSessions[hour]!,
        bySource: hourSources[hour]!,
      }));
      const favoriteDayOfWeek = weekdays.some((item) => item.sessionsCount > 0)
        ? weekdays.reduce((best, item) => (item.averageSeconds > best.averageSeconds ? item : best)).dayOfWeek
        : null;
      const peakHour = hours.some((item) => item.sessionsCount > 0)
        ? hours.reduce((best, item) => (item.totalSeconds > best.totalSeconds ? item : best)).hour
        : null;

      const sourceTotals = emptySourceBucketRecord();
      for (const day of allDays) for (const source of READING_SESSION_SOURCE_BUCKETS) sourceTotals[source] += day.bySource[source];
      const sourceSlices = READING_SESSION_SOURCE_BUCKETS.filter((source) => sourceTotals[source] > 0).map((source) => ({
        bucket: source,
        totalSeconds: sourceTotals[source],
      }));
      const sourceDuration = this.sumDays(allDays);

      const paceByMedia = new Map(pace.byMedia.map((item) => [item.bucket, item]));

      return {
        generatedAt: new Date().toISOString(),
        timezone: timeZone,
        libraryIds: query.libraryIds?.length ? [...(libraryIds ?? [])].sort((a, b) => a - b) : [],
        achievementsEnabled: (user.settings?.achievementPreferences as { enabled?: unknown } | undefined)?.enabled !== false,
        snapshot: {
          today: this.sumDays(allDays.slice(-1)),
          lastSevenDays: this.sumDays(allDays.slice(-7)),
          previousSevenDays: this.sumDays(allDays.slice(-14, -7)),
          ...streak,
          completedBooksYtd: completedBooks,
        },
        dailyActivity: { days: dailyDays },
        calendar: { year, availableYears, days: calendarDays },
        goal: {
          year,
          goalBooks,
          completedBooks,
          projectedBooks,
          status: goalStatus,
          points: goalPoints,
        },
        rhythm: {
          windowDays: ACTIVITY_OVERVIEW_DAYS,
          sessionsCount: allDays.reduce((sum, day) => sum + day.sessionsCount, 0),
          weekdays,
          hours,
          favoriteDayOfWeek,
          peakHour,
        },
        completion: {
          availableSince: firstCompletion ? `${firstCompletion.year}-${String(firstCompletion.month).padStart(2, '0')}-01` : null,
          months: completionMonths,
          funnel,
        },
        sources: {
          windowDays: ACTIVITY_OVERVIEW_DAYS,
          totals: sourceDuration,
          slices: sourceSlices,
        },
        pace: {
          ...pace.overall,
          byMedia: ACTIVITY_MEDIA_BUCKETS.map((bucket) => ({
            bucket,
            eligibleSessions: paceByMedia.get(bucket)?.eligibleSessions ?? 0,
            medianDurationSeconds: paceByMedia.get(bucket)?.medianDurationSeconds ?? null,
            medianProgressDelta: paceByMedia.get(bucket)?.medianProgressDelta ?? null,
          })),
        },
      };
    });
  }

  async getActivityCalendar(user: RequestUser, year: number, query: ActivityCalendarQueryDto): Promise<ActivityCalendarResponse> {
    const timeZone = resolveTimeZone(user.settings?.timezone, 'UTC');
    const currentYear = Number(toDateKeyInTimeZone(new Date(), timeZone).slice(0, 4));
    if (!Number.isInteger(year) || year < 1970 || year > currentYear) throw new BadRequestException('Invalid activity year');
    const key = this.buildUserCacheKey('activity-calendar', user, {
      libraries: this.normalizeLibraryIds(query.libraryIds),
      timeZone,
      year,
    });

    this.readingAttemptEvents.flushPendingChanges(user.id);
    return this.cache.get(String(user.id), principalCacheKey(user, key), async () => {
      const libraryIds = this.repo.resolveActivityLibraryIds(await this.statsLibraryIds(user, query.libraryIds), query.libraryIds);
      const availableYears = [...new Set([...(await this.repo.getActivityAvailableYears(user.id, libraryIds, timeZone)), currentYear])].sort(
        (a, b) => a - b,
      );
      if (year < availableYears[0]!) throw new BadRequestException('Activity year is not available');

      const startDay = `${year}-01-01`;
      const endDay = `${year}-12-31`;
      const range = getDayRangeForDateKeys([startDay, endDay], timeZone)!;
      const byDay = new Map<string, ActivityDayPoint>();
      await this.forEachActivitySession(user.id, libraryIds, range.start, range.end, (session) => {
        const media = this.mediaBucket(session.sessionType);
        const source = toReadingSessionSourceBucket(session.source);
        for (const segment of splitReadingSessionByDay(session, timeZone)) {
          if (segment.day < startDay || segment.day > endDay) continue;
          const point = byDay.get(segment.day) ?? this.emptyActivityDay(segment.day);
          this.addDuration(point, segment.readingSeconds, media);
          point.sessionsCount += 1;
          point.bySource[source] += segment.readingSeconds;
          byDay.set(segment.day, point);
        }
      });
      return { year, availableYears, days: this.dateKeys(startDay, endDay).map((day) => byDay.get(day) ?? this.emptyActivityDay(day)) };
    });
  }

  async getActivityDay(user: RequestUser, day: string, query: ActivityDayQueryDto): Promise<ActivityDayDetailResponse> {
    if (!isDateKey(day)) throw new BadRequestException('Invalid activity day');
    const timeZone = resolveTimeZone(user.settings?.timezone, 'UTC');
    const libraryIds = this.repo.resolveActivityLibraryIds(await this.statsLibraryIds(user, query.libraryIds), query.libraryIds);
    const range = getDayRangeForDateKeys([day], timeZone)!;
    const totals = this.emptyActivityDay(day);
    const sessions: ActivityDayDetailResponse['sessions'] = [];

    const consume = (session: ActivitySessionRow) => {
      const segment = splitReadingSessionByDay(session, timeZone).find((item) => item.day === day);
      if (!segment) return;
      const mediaBucket = this.mediaBucket(session.sessionType);
      const sourceBucket = toReadingSessionSourceBucket(session.source);
      this.addDuration(totals, segment.readingSeconds, mediaBucket);
      totals.sessionsCount += 1;
      totals.bySource[sourceBucket] += segment.readingSeconds;
      if (session.blocked) return;
      sessions.push({
        id: session.id,
        bookId: session.bookId,
        bookFileId: session.bookFileId,
        bookTitle: session.bookTitle,
        hasCover: session.coverSource != null,
        coverVersion: session.metadataUpdatedAt?.toISOString() ?? null,
        format: session.format,
        mediaBucket,
        sourceBucket,
        startedAt: session.startedAt.toISOString(),
        endedAt: session.endedAt.toISOString(),
        durationOnDaySeconds: segment.readingSeconds,
        progressDelta: session.progressDelta,
      });
    };
    await this.forEachActivitySession(user.id, libraryIds, range.start, range.end, consume, this.contentFilters(user));
    sessions.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
    return { day, timezone: timeZone, totals, sessions };
  }

  async getActivitySessionPatterns(user: RequestUser, query: UserStatisticsFilterQueryDto): Promise<ActivitySessionPatternsResponse> {
    const timeZone = resolveTimeZone(user.settings?.timezone, 'UTC');
    const today = toDateKeyInTimeZone(new Date(), timeZone);
    const startDay = addDateKeyDays(today, -(ACTIVITY_DETAILS_WINDOW_DAYS - 1));
    const key = this.buildUserCacheKey('activity-session-patterns', user, {
      libraries: this.normalizeLibraryIds(query.libraryIds),
      timeZone,
      today,
    });

    this.readingAttemptEvents.flushPendingChanges(user.id);
    return this.cache.get(String(user.id), principalCacheKey(user, key), async () => {
      const libraryIds = this.repo.resolveActivityLibraryIds(await this.statsLibraryIds(user, query.libraryIds), query.libraryIds);
      const range = getDayRangeForDateKeys([startDay, today], timeZone)!;
      const durations: number[] = [];
      const bucketTotals = new Map<ActivitySessionDurationBucket, { sessionsCount: number; totalSeconds: number }>();
      const weekTotals = new Map<string, { sessionsCount: number; totalSeconds: number }>();

      await this.forEachActivitySession(user.id, libraryIds, range.start, range.end, (session) => {
        const localDay = toDateKeyInTimeZone(session.startedAt, timeZone);
        if (localDay < startDay || localDay > today || session.durationSeconds <= 0) return;
        const duration = session.durationSeconds;
        const bucket: ActivitySessionDurationBucket = duration < 900 ? 'short' : duration < 1800 ? 'medium' : duration < 3600 ? 'long' : 'extended';
        const bucketValue = bucketTotals.get(bucket) ?? { sessionsCount: 0, totalSeconds: 0 };
        bucketValue.sessionsCount += 1;
        bucketValue.totalSeconds += duration;
        bucketTotals.set(bucket, bucketValue);

        const week = this.weekStart(localDay);
        const weekValue = weekTotals.get(week) ?? { sessionsCount: 0, totalSeconds: 0 };
        weekValue.sessionsCount += 1;
        weekValue.totalSeconds += duration;
        weekTotals.set(week, weekValue);
        durations.push(duration);
      });

      durations.sort((a, b) => a - b);
      const durationBuckets: ActivitySessionPatternsResponse['durationBuckets'] = (
        ['short', 'medium', 'long', 'extended'] as ActivitySessionDurationBucket[]
      ).map((bucket) => ({ bucket, ...(bucketTotals.get(bucket) ?? { sessionsCount: 0, totalSeconds: 0 }) }));
      const weeks: ActivitySessionPatternsResponse['weeks'] = [];
      for (let cursor = this.weekStart(startDay); cursor <= this.weekStart(today); cursor = addDateKeyDays(cursor, 7)) {
        weeks.push({ weekStart: cursor, ...(weekTotals.get(cursor) ?? { sessionsCount: 0, totalSeconds: 0 }) });
      }
      const activeWeeks = weeks.filter((week) => week.sessionsCount > 0).length;

      return {
        generatedAt: new Date().toISOString(),
        timezone: timeZone,
        windowDays: ACTIVITY_DETAILS_WINDOW_DAYS,
        sampleCount: durations.length,
        typicalDurationSeconds: durations.length ? Math.round(durations.reduce((sum, value) => sum + value, 0) / durations.length) : null,
        medianDurationSeconds: this.percentile(durations, 50),
        sessionsPerActiveWeek: activeWeeks ? Number((durations.length / activeWeeks).toFixed(1)) : null,
        durationBuckets,
        weeks,
      };
    });
  }

  async getActivityCompletionSpeed(user: RequestUser, query: ActivityCompletionSpeedQueryDto): Promise<ActivityCompletionSpeedResponse> {
    const timeZone = resolveTimeZone(user.settings?.timezone, 'UTC');
    const today = toDateKeyInTimeZone(new Date(), timeZone);
    const startDay = addDateKeyDays(today, -(ACTIVITY_DETAILS_LONG_WINDOW_DAYS - 1));
    const selectedFormat = query.format?.trim().toUpperCase() || null;
    const key = this.buildUserCacheKey('activity-completion-speed', user, {
      libraries: this.normalizeLibraryIds(query.libraryIds),
      timeZone,
      today,
      format: selectedFormat ?? '',
    });

    this.readingAttemptEvents.flushPendingChanges(user.id);
    return this.cache.get(String(user.id), principalCacheKey(user, key), async () => {
      const libraryIds = this.repo.resolveActivityLibraryIds(await this.statsLibraryIds(user, query.libraryIds), query.libraryIds);
      const range = getDayRangeForDateKeys([startDay, today], timeZone)!;
      const rows = await this.repo.getActivityCompletionSpeedRows(user.id, libraryIds, this.contentFilters(user), range.start);
      const availableFormats = [...new Set(rows.map((row) => row.format.toUpperCase()))].sort();
      const values = rows
        .filter((row) => selectedFormat == null || row.format.toUpperCase() === selectedFormat)
        .map((row) => this.dateKeyDifference(toDateKeyInTimeZone(row.firstStartedAt, timeZone), toDateKeyInTimeZone(row.completedAt, timeZone)))
        .sort((a, b) => a - b);
      const bucketCounts = new Map<ActivityCompletionSpeedBucket, number>();
      for (const value of values) {
        const bucket: ActivityCompletionSpeedBucket =
          value <= 7
            ? 'up_to_7'
            : value <= 30
              ? '8_to_30'
              : value <= 90
                ? '31_to_90'
                : value <= 180
                  ? '91_to_180'
                  : value <= 365
                    ? '181_to_365'
                    : 'over_365';
        bucketCounts.set(bucket, (bucketCounts.get(bucket) ?? 0) + 1);
      }
      const buckets = (['up_to_7', '8_to_30', '31_to_90', '91_to_180', '181_to_365', 'over_365'] as ActivityCompletionSpeedBucket[]).map(
        (bucket) => ({ bucket, completionsCount: bucketCounts.get(bucket) ?? 0 }),
      );

      return {
        generatedAt: new Date().toISOString(),
        timezone: timeZone,
        windowDays: ACTIVITY_DETAILS_LONG_WINDOW_DAYS,
        selectedFormat,
        availableFormats,
        sampleCount: values.length,
        medianDays: this.percentile(values, 50),
        percentile75Days: this.percentile(values, 75),
        percentile90Days: this.percentile(values, 90),
        buckets,
      };
    });
  }

  async getActivityGenreTime(user: RequestUser, query: UserStatisticsFilterQueryDto): Promise<ActivityGenreTimeResponse> {
    const timeZone = resolveTimeZone(user.settings?.timezone, 'UTC');
    const today = toDateKeyInTimeZone(new Date(), timeZone);
    const startDay = addDateKeyDays(today, -(ACTIVITY_DETAILS_WINDOW_DAYS - 1));
    const key = this.buildUserCacheKey('activity-genre-time', user, {
      libraries: this.normalizeLibraryIds(query.libraryIds),
      timeZone,
      today,
    });

    this.readingAttemptEvents.flushPendingChanges(user.id);
    return this.cache.get(String(user.id), principalCacheKey(user, key), async () => {
      const libraryIds = this.repo.resolveActivityLibraryIds(await this.statsLibraryIds(user, query.libraryIds), query.libraryIds);
      const range = getDayRangeForDateKeys([startDay, today], timeZone)!;
      const rows = await this.repo.getActivityGenreTimeRows(user.id, libraryIds, this.contentFilters(user), range.start);
      const genres: ActivityGenreTimeResponse['genres'] = [];
      for (const row of rows) {
        let genre = genres.find((item) => item.genre === row.genre);
        if (!genre) {
          genre = { genre: row.genre, totalSeconds: Number(row.genreTotalSeconds), authors: [] };
          genres.push(genre);
        }
        let author = genre.authors.find((item) => item.author === row.author);
        if (!author) {
          author = { author: row.author, totalSeconds: Number(row.authorTotalSeconds), books: [] };
          genre.authors.push(author);
        }
        author.books.push({ bookId: Number(row.bookId), title: row.bookTitle, totalSeconds: Number(row.bookTotalSeconds) });
      }

      return {
        generatedAt: new Date().toISOString(),
        timezone: timeZone,
        windowDays: ACTIVITY_DETAILS_WINDOW_DAYS,
        totalSeconds: genres.reduce((sum, genre) => sum + genre.totalSeconds, 0),
        genres,
      };
    });
  }

  async getActivityPaceDetail(user: RequestUser, query: ActivityPaceQueryDto): Promise<ActivityPaceDetailResponse> {
    const timeZone = resolveTimeZone(user.settings?.timezone, 'UTC');
    const today = toDateKeyInTimeZone(new Date(), timeZone);
    const startDay = addDateKeyDays(today, -(ACTIVITY_DETAILS_LONG_WINDOW_DAYS - 1));
    const selectedFormat = query.format?.trim().toUpperCase() || null;
    const selectedMedia = query.media ?? null;
    const key = this.buildUserCacheKey('activity-pace-detail', user, {
      libraries: this.normalizeLibraryIds(query.libraryIds),
      timeZone,
      today,
      format: selectedFormat ?? '',
      media: selectedMedia ?? '',
    });

    this.readingAttemptEvents.flushPendingChanges(user.id);
    return this.cache.get(String(user.id), principalCacheKey(user, key), async () => {
      const libraryIds = this.repo.resolveActivityLibraryIds(await this.statsLibraryIds(user, query.libraryIds), query.libraryIds);
      const range = getDayRangeForDateKeys([startDay, today], timeZone)!;
      const detail = await this.repo.getActivityPaceBands(user.id, libraryIds, range.start, selectedFormat ?? undefined, selectedMedia ?? undefined);
      const byBand = new Map(detail.bands.map((item) => [item.band, item]));
      const bands = (['under_15', '15_to_30', '30_to_60', '60_to_120', '120_to_240'] as ActivityPaceDurationBand[]).map((band) => ({
        band,
        medianProgressDelta: byBand.get(band)?.medianProgressDelta ?? null,
        sampleCount: byBand.get(band)?.sampleCount ?? 0,
      }));

      return {
        generatedAt: new Date().toISOString(),
        timezone: timeZone,
        windowDays: ACTIVITY_DETAILS_LONG_WINDOW_DAYS,
        selectedFormat,
        selectedMedia,
        availableFormats: detail.availableFormats,
        sampleCount: bands.reduce((sum, band) => sum + band.sampleCount, 0),
        bands,
      };
    });
  }

  async getSummary(user: RequestUser, query: UserStatisticsFilterQueryDto): Promise<UserStatisticsSummary> {
    const key = this.buildUserCacheKey('summary', user, { libraries: this.normalizeLibraryIds(query.libraryIds) });
    this.readingAttemptEvents.flushPendingChanges(user.id);
    return this.cache.get(String(user.id), principalCacheKey(user, key), async () => {
      const summary = await this.repo.getSummary(
        user.id,
        await this.statsLibraryIds(user, query.libraryIds),
        query.libraryIds,
        this.contentFilters(user),
      );
      return {
        ...summary,
        meanProgressPercent: Number(summary.meanProgressPercent.toFixed(2)),
      };
    });
  }

  private toTimelineItem(row: {
    sessionId: number;
    bookId: number;
    bookTitle: string | null;
    bookFormat: string | null;
    source: ReadingSessionSource | null;
    startedAt: Date;
    endedAt: Date;
    durationSeconds: number;
  }): UserReadingSessionTimelineItem {
    return {
      sessionId: row.sessionId,
      bookId: row.bookId,
      bookTitle: row.bookTitle,
      bookFormat: row.bookFormat,
      bookSource: toReadingSessionSourceBucket(row.source),
      startedAt: row.startedAt.toISOString(),
      endedAt: row.endedAt.toISOString(),
      durationSeconds: row.durationSeconds,
    };
  }

  async getSessionTimeline(user: RequestUser, query: UserSessionTimelineQueryDto): Promise<UserReadingSessionTimeline> {
    const now = new Date();
    const defaultYear = this.getUtcIsoWeekYear(now);
    const defaultWeek = this.getUtcIsoWeek(now);
    const year = query.year ?? defaultYear;
    const weeksInYear = this.getUtcIsoWeeksInYear(year);
    const week = Math.min(Math.max(query.week ?? defaultWeek, 1), weeksInYear);
    const weekStart = this.getUtcIsoWeekStart(year, week);
    const weekEndExclusive = new Date(weekStart);
    weekEndExclusive.setUTCDate(weekEndExclusive.getUTCDate() + 7);

    const key = this.buildUserCacheKey('session-timeline', user, {
      libraries: this.normalizeLibraryIds(query.libraryIds),
      year,
      week,
    });

    this.readingAttemptEvents.flushPendingChanges(user.id);
    return this.cache.get(String(user.id), principalCacheKey(user, key), async () => {
      const rows = await this.repo.getSessionTimelineItems(
        user.id,
        await this.statsLibraryIds(user, query.libraryIds),
        query.libraryIds,
        this.contentFilters(user),
        weekStart,
        weekEndExclusive,
        SESSION_TIMELINE_MAX_SESSIONS,
      );
      const weekEnd = new Date(weekStart);
      weekEnd.setUTCDate(weekEnd.getUTCDate() + 6);

      return {
        year,
        week,
        weekStart: this.formatDayKey(weekStart),
        weekEnd: this.formatDayKey(weekEnd),
        items: rows.map((row) => this.toTimelineItem(row)),
      };
    });
  }

  async updateSessionTimelineSession(
    user: RequestUser,
    sessionId: number,
    dto: UpdateUserSessionTimelineSessionDto,
    query: UserStatisticsFilterQueryDto,
  ): Promise<UserReadingSessionTimelineItem> {
    const startedAt = new Date(dto.startedAt);
    const endedAt = new Date(dto.endedAt);
    if (!Number.isFinite(startedAt.getTime()) || !Number.isFinite(endedAt.getTime())) {
      throw new BadRequestException('Invalid session timestamps');
    }
    if (endedAt <= startedAt) {
      throw new BadRequestException('Session end time must be after start time');
    }

    const existing = await this.repo.getSessionTimelineSessionById(
      user.id,
      await this.libraryScope.visibleIdsOrAll(user),
      query.libraryIds,
      this.contentFilters(user),
      sessionId,
    );
    if (!existing) {
      throw new NotFoundException('Reading session not found');
    }

    const proposedDuration = Math.round((endedAt.getTime() - startedAt.getTime()) / 1000);
    if (proposedDuration !== existing.durationSeconds) {
      throw new BadRequestException('Dragging can move a session only; duration cannot change');
    }

    const moveResult = await this.repo.moveSessionTimelineSessionAtomic(
      user.id,
      sessionId,
      existing.libraryId,
      existing.startedAt,
      existing.endedAt,
      startedAt,
      endedAt,
      proposedDuration,
      resolveTimeZone((user.settings as { timezone?: unknown } | undefined)?.timezone, 'UTC'),
    );
    if (moveResult.conflict) {
      const conflictStart = moveResult.conflict.startedAt.toISOString();
      throw new ConflictException(`Session overlaps with #${moveResult.conflict.sessionId} starting at ${conflictStart}`);
    }
    if (!moveResult.updated) {
      throw new NotFoundException('Reading session not found');
    }

    this.cache.clearForScope(String(user.id));

    return this.toTimelineItem(moveResult.updated);
  }

  private readingStatsPeriod(user: RequestUser, query: ReadingStatsQueryDto): ReadingStatsPeriod {
    return resolveReadingStatsPeriod(query.period, resolveTimeZone(user.settings?.timezone, 'UTC'));
  }

  /**
   * Caches one My Reading answer per user, libraries, zone, day and period, and resolves the
   * libraries it may read inside the load so a cache hit costs no visibility lookup.
   */
  private cachedReadingStats<T>(
    metric: string,
    user: RequestUser,
    query: UserStatisticsFilterQueryDto,
    keyParams: Record<string, string | number | undefined>,
    load: (libraryIds: number[] | null) => Promise<T>,
  ): Promise<T> {
    const key = this.buildUserCacheKey(metric, user, { libraries: this.normalizeLibraryIds(query.libraryIds), ...keyParams });
    this.readingAttemptEvents.flushPendingChanges(user.id);
    return this.cache.get(String(user.id), principalCacheKey(user, key), async () =>
      load(this.repo.resolveActivityLibraryIds(await this.statsLibraryIds(user, query.libraryIds), query.libraryIds)),
    );
  }

  private periodCacheParams(period: ReadingStatsPeriod): Record<string, string> {
    return { timeZone: period.timezone, today: period.today, period: period.key };
  }

  private periodRange(period: ReadingStatsPeriod, previous = false): { start: Date; end: Date } {
    const days = previous ? [period.previousStartDay, period.previousEndDay] : [period.startDay, period.endDay];
    return getDayRangeForDateKeys(days, period.timezone)!;
  }

  private sessionFormat(format: string | null): string | null {
    const normalized = format?.trim().toLowerCase();
    return normalized ? normalized : null;
  }

  async getReadingYear(user: RequestUser, query: ReadingStatsQueryDto): Promise<ReadingYearResponse> {
    const period = this.readingStatsPeriod(user, query);
    const goalBooks = this.readingGoalBooks(user);
    const currentYear = Number(period.today.slice(0, 4));

    return this.cachedReadingStats('reading-year', user, query, { ...this.periodCacheParams(period), goal: goalBooks ?? 0 }, async (libraryIds) => {
      const timeZone = period.timezone;
      const range = getDayRangeForDateKeys([period.previousStartDay, period.endDay], timeZone)!;
      const secondsByDay = new Map<string, number>();
      await this.forEachActivitySession(user.id, libraryIds, range.start, range.end, (session) => {
        for (const segment of splitReadingSessionByDay(session, timeZone)) {
          if (segment.day < period.previousStartDay || segment.day > period.endDay) continue;
          secondsByDay.set(segment.day, (secondsByDay.get(segment.day) ?? 0) + segment.readingSeconds);
        }
      });

      let totalSeconds = 0;
      let previousTotalSeconds = 0;
      let daysRead = 0;
      for (const [day, seconds] of secondsByDay) {
        if (day >= period.startDay) {
          totalSeconds += seconds;
          if (seconds > 0) daysRead += 1;
        } else if (day <= period.previousEndDay) {
          previousTotalSeconds += seconds;
        }
      }

      const [activeDayRows, availableYearsRaw, finished] = await Promise.all([
        this.repo.getActivityActiveDays(user.id, libraryIds),
        this.repo.getActivityAvailableYears(user.id, libraryIds, timeZone),
        this.repo.getFinishedInPeriod(user.id, libraryIds, this.contentFilters(user), period.startDay, period.endDay, goalBooks),
      ]);
      const activeDays = new Set(activeDayRows);
      for (const [day, seconds] of secondsByDay) if (seconds > 0) activeDays.add(day);
      const streaks = computeReadingStreaks(activeDays, period.today);

      return {
        period,
        availableYears: [...new Set([...availableYearsRaw, currentYear])].sort((a, b) => b - a),
        totalSeconds,
        previousTotalSeconds,
        finishedCount: finished.finishedCount,
        goalBooks,
        goalReachedOn: finished.goalReachedOn,
        currentStreak: streaks.currentStreak,
        longestStreak: streaks.longestStreak,
        longestStreakEnd: streaks.longestStreakEnd,
        daysRead,
        daysElapsed: dateKeySpanDays(period.startDay, readingStatsElapsedEnd(period)),
      };
    });
  }

  async getReadingCalendar(user: RequestUser, query: ReadingStatsQueryDto): Promise<ReadingCalendarResponse> {
    const period = this.readingStatsPeriod(user, query);

    return this.cachedReadingStats('reading-calendar', user, query, this.periodCacheParams(period), async (libraryIds) => {
      const timeZone = period.timezone;
      const range = this.periodRange(period);
      const days = new Map<string, ReadingCalendarDay>();
      const parts = new Map<string, ReadingCalendarPart>();

      await this.forEachActivitySession(user.id, libraryIds, range.start, range.end, (session) => {
        const medium = this.mediaBucket(session.sessionType);
        const device: ReadingStatsDevice = session.source ?? 'unknown';
        const format = this.sessionFormat(session.format) ?? 'unknown';
        for (const segment of splitReadingSessionByDay(session, timeZone)) {
          if (segment.day < period.startDay || segment.day > period.endDay) continue;
          const day = days.get(segment.day) ?? { day: segment.day, readingSeconds: 0, listeningSeconds: 0, sessionsCount: 0 };
          if (medium === 'listening') day.listeningSeconds += segment.readingSeconds;
          else day.readingSeconds += segment.readingSeconds;
          day.sessionsCount += 1;
          days.set(segment.day, day);

          const partKey = `${segment.day}|${device}|${medium}|${format}`;
          const part = parts.get(partKey) ?? { day: segment.day, device, medium, format, seconds: 0 };
          part.seconds += segment.readingSeconds;
          parts.set(partKey, part);
        }
      });

      return {
        period,
        days: [...days.values()].filter((day) => day.readingSeconds + day.listeningSeconds > 0).sort((a, b) => a.day.localeCompare(b.day)),
        parts: [...parts.values()]
          .filter((part) => part.seconds > 0)
          .sort(
            (a, b) =>
              a.day.localeCompare(b.day) || a.device.localeCompare(b.device) || a.medium.localeCompare(b.medium) || a.format.localeCompare(b.format),
          ),
      };
    });
  }

  async getReadingDay(user: RequestUser, day: string, query: UserStatisticsFilterQueryDto): Promise<ReadingDayResponse> {
    if (!isDateKey(day)) throw new BadRequestException('Invalid reading day');
    const timeZone = resolveTimeZone(user.settings?.timezone, 'UTC');

    return this.cachedReadingStats('reading-day', user, query, { timeZone, day }, async (libraryIds) => {
      const range = getDayRangeForDateKeys([day], timeZone)!;
      const response: ReadingDayResponse = { day, timezone: timeZone, readingSeconds: 0, listeningSeconds: 0, sessionsCount: 0, sessions: [] };

      const consume = (session: ActivitySessionRow) => {
        const segment = splitReadingSessionByDay(session, timeZone).find((item) => item.day === day);
        if (!segment) return;
        const medium = this.mediaBucket(session.sessionType);
        if (medium === 'listening') response.listeningSeconds += segment.readingSeconds;
        else response.readingSeconds += segment.readingSeconds;
        response.sessionsCount += 1;
        if (session.blocked) return;
        const item: ReadingDaySession = {
          id: session.id,
          bookId: session.bookId,
          bookTitle: session.bookTitle,
          hasCover: session.coverSource != null,
          coverVersion: session.metadataUpdatedAt?.toISOString() ?? null,
          format: this.sessionFormat(session.format),
          medium,
          device: session.source ?? 'unknown',
          startedAt: session.startedAt.toISOString(),
          endedAt: session.endedAt.toISOString(),
          secondsOnDay: segment.readingSeconds,
          progressDelta: session.progressDelta,
        };
        response.sessions.push(item);
      };
      await this.forEachActivitySession(user.id, libraryIds, range.start, range.end, consume, this.contentFilters(user));

      response.sessions.sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.id - b.id);
      return response;
    });
  }

  async getReadingRhythm(user: RequestUser, query: ReadingStatsQueryDto): Promise<ReadingRhythmResponse> {
    const period = this.readingStatsPeriod(user, query);

    return this.cachedReadingStats('reading-rhythm', user, query, this.periodCacheParams(period), async (libraryIds) => {
      const range = this.periodRange(period);
      const cells = await this.repo.getReadingRhythmCells(user.id, libraryIds, period.timezone, range.start, range.end);
      return { period, cells: cells.filter((cell) => cell.sessionsCount > 0) };
    });
  }

  /** Books in progress now; the period does not apply. */
  async getNightstand(user: RequestUser, query: ReadingStatsQueryDto): Promise<NightstandResponse> {
    const timeZone = resolveTimeZone(user.settings?.timezone, 'UTC');
    const today = toDateKeyInTimeZone(new Date(), timeZone);

    return this.cachedReadingStats('nightstand', user, query, { timeZone, today }, async (libraryIds) => {
      const paceSince = getDayRangeForDateKeys([addDateKeyDays(today, -(USUAL_PACE_DAYS - 1))], timeZone)!.start;
      const [shelf, usualPace] = await Promise.all([
        this.repo.getNightstandBooks(user.id, libraryIds, this.contentFilters(user), NIGHTSTAND_BOOK_LIMIT),
        this.repo.getUsualPaceByMedium(user.id, libraryIds, paceSince),
      ]);
      const stalledBefore = addDateKeyDays(today, -STALLED_AFTER_DAYS);

      return {
        total: shelf.total,
        books: shelf.books.map((row) => {
          const medium: ActivityMediaBucket = row.lastSessionType ? this.mediaBucket(row.lastSessionType) : 'reading';
          const percentage = clampPercentage(row.percentage);
          return {
            bookId: row.bookId,
            title: row.title,
            authors: row.authors,
            hasCover: row.coverSource != null,
            coverVersion: row.metadataUpdatedAt?.toISOString() ?? null,
            percentage,
            lastReadAt: row.lastReadAt.toISOString(),
            medium,
            timeLeftSeconds: nightstandTimeLeft({ percentage, secondsInBook: row.secondsInBook, usualPace: usualPace[medium] ?? null }),
            stalled: toDateKeyInTimeZone(row.lastReadAt, timeZone) < stalledBefore,
            ...(row.issue ? { issue: row.issue, seriesName: row.seriesName } : {}),
          };
        }),
      };
    });
  }

  async getFinishedBooks(user: RequestUser, query: ReadingStatsQueryDto): Promise<FinishedBooksResponse> {
    const period = this.readingStatsPeriod(user, query);
    const goalBooks = this.readingGoalBooks(user);

    return this.cachedReadingStats('finished-books', user, query, { ...this.periodCacheParams(period), goal: goalBooks ?? 0 }, async (libraryIds) => {
      const [rows, months] = await Promise.all([
        this.repo.getFinishedBooksInPeriod(user.id, libraryIds, this.contentFilters(user), period.startDay, period.endDay, FINISHED_BOOKS_LIMIT + 1),
        this.repo.getActivityCompletionTimeline(user.id, libraryIds, this.contentFilters(user)),
      ]);

      return {
        period,
        goalBooks,
        books: rows.slice(0, FINISHED_BOOKS_LIMIT).map((row) => ({
          bookId: row.bookId,
          title: row.title,
          hasCover: row.coverSource != null,
          coverVersion: row.metadataUpdatedAt?.toISOString() ?? null,
          startedOn: row.startedOn,
          endedOn: row.endedOn,
          listened: row.listened,
        })),
        truncated: rows.length > FINISHED_BOOKS_LIMIT,
        months: months.map((row) => ({ year: row.year, month: row.month, count: row.count })),
      };
    });
  }

  async getGenreHours(user: RequestUser, query: ReadingStatsQueryDto): Promise<GenreHoursResponse> {
    const period = this.readingStatsPeriod(user, query);

    return this.cachedReadingStats('genre-hours', user, query, this.periodCacheParams(period), async (libraryIds) => {
      const range = this.periodRange(period);
      const result = await this.repo.getGenreHours(user.id, libraryIds, this.contentFilters(user), range.start, range.end, {
        genres: GENRE_HOURS_GENRE_LIMIT,
        authors: GENRE_HOURS_AUTHOR_LIMIT,
        books: GENRE_HOURS_BOOK_LIMIT,
      });
      return {
        period,
        totalSeconds: result.totalSeconds,
        genres: foldGenreHours(result.rows),
        moreGenresCount: result.moreGenresCount,
        moreGenresSeconds: result.moreGenresSeconds,
      };
    });
  }

  async getWhereYouStop(user: RequestUser, query: ReadingStatsQueryDto): Promise<WhereYouStopResponse> {
    const period = this.readingStatsPeriod(user, query);

    return this.cachedReadingStats('where-you-stop', user, query, this.periodCacheParams(period), async (libraryIds) => {
      const current = this.periodRange(period);
      const previous = this.periodRange(period, true);
      const funnels = (range: { start: Date; end: Date }) =>
        this.repo.getStopFunnels(user.id, libraryIds, this.contentFilters(user), range.start, range.end, READING_STATS_FINISHED_PROGRESS);
      const [currentFunnels, previousFunnels] = await Promise.all([funnels(current), funnels(previous)]);
      return { period, current: currentFunnels, previous: previousFunnels };
    });
  }

  async getStoppedBooks(user: RequestUser, query: StoppedBooksQueryDto): Promise<StoppedBooksResponse> {
    const period = this.readingStatsPeriod(user, query);
    const stage = query.stage;
    const medium = query.medium ?? 'all';

    return this.cachedReadingStats('where-you-stop-books', user, query, { ...this.periodCacheParams(period), stage, medium }, async (libraryIds) => {
      const range = this.periodRange(period);
      const result = await this.repo.getStoppedBooks(
        user.id,
        libraryIds,
        this.contentFilters(user),
        range.start,
        range.end,
        medium,
        stopStageRange(stage),
        STOPPED_BOOKS_LIMIT,
      );
      return {
        stage,
        medium,
        total: result.total,
        books: result.books.map((row) => ({
          bookId: row.bookId,
          title: row.title,
          hasCover: row.coverSource != null,
          coverVersion: row.metadataUpdatedAt?.toISOString() ?? null,
          progress: row.progress,
        })),
      };
    });
  }

  async getSessionLength(user: RequestUser, query: ReadingStatsQueryDto): Promise<SessionLengthResponse> {
    const period = this.readingStatsPeriod(user, query);

    return this.cachedReadingStats('session-length', user, query, this.periodCacheParams(period), async (libraryIds) => {
      const timeZone = period.timezone;
      const range = this.periodRange(period);
      const durations: number[] = [];
      const buckets = new Map<ActivitySessionDurationBucket, { sessionsCount: number; totalSeconds: number }>();
      const weekDurations = new Map<string, number[]>();

      await this.forEachActivitySession(user.id, libraryIds, range.start, range.end, (session) => {
        const duration = session.durationSeconds;
        if (duration <= 0) return;
        const localDay = toDateKeyInTimeZone(session.startedAt, timeZone);
        if (localDay < period.startDay || localDay > period.endDay) return;

        durations.push(duration);
        const bucket = sessionLengthBucket(duration);
        const bucketTotals = buckets.get(bucket) ?? { sessionsCount: 0, totalSeconds: 0 };
        bucketTotals.sessionsCount += 1;
        bucketTotals.totalSeconds += duration;
        buckets.set(bucket, bucketTotals);

        const week = this.weekStart(localDay);
        const inWeek = weekDurations.get(week) ?? [];
        inWeek.push(duration);
        weekDurations.set(week, inWeek);
      });

      const weeks: SessionLengthResponse['weeks'] = [];
      const lastWeek = this.weekStart(readingStatsElapsedEnd(period));
      for (let cursor = this.weekStart(period.startDay); cursor <= lastWeek; cursor = addDateKeyDays(cursor, 7)) {
        const inWeek = weekDurations.get(cursor) ?? [];
        weeks.push({
          weekStart: cursor,
          sessionsCount: inWeek.length,
          totalSeconds: inWeek.reduce((sum, value) => sum + value, 0),
          typicalSeconds: timeWeightedMedian(inWeek),
        });
      }

      return {
        period,
        typicalSeconds: timeWeightedMedian(durations),
        buckets: SESSION_LENGTH_BUCKETS.map((bucket) => ({ bucket, ...(buckets.get(bucket) ?? { sessionsCount: 0, totalSeconds: 0 }) })),
        weeks,
      };
    });
  }

  async recomputeRecentDailyStats(days = 2) {
    const result = await this.repo.recomputeRecentDailyStats(days);
    this.cache.clear();
    return result;
  }

  listUserIdsWithReadingHistory() {
    return this.repo.listUserIdsWithReadingHistory();
  }

  getUserTimeZone(userId: number) {
    return this.repo.getUserTimeZone(userId);
  }

  async rebuildDailyStatsForUser(userId: number, timeZone: string) {
    this.rebuilding.set(userId, (this.rebuilding.get(userId) ?? 0) + 1);
    try {
      const result = await this.repo.rebuildDailyStatsForUser(userId, timeZone);
      this.cache.clearForScope(String(userId));
      return result;
    } finally {
      const others = this.rebuilding.get(userId)! - 1;
      if (others > 0) this.rebuilding.set(userId, others);
      else this.rebuilding.delete(userId);
    }
  }

  /** Whether the reader's daily totals may still be cut in another time zone than their sessions are. */
  isRebuildingDailyStats(userId: number): boolean {
    return this.rebuilding.has(userId);
  }
}
