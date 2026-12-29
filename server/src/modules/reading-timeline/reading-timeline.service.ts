import { BadRequestException, Injectable } from '@nestjs/common';
import type {
  ReadingTimelineCalendar,
  ReadingTimelineDay,
  ReadingTimelineDayResponse,
  ReadingTimelineDaysPage,
  ReadingTimelineOrder,
} from '@bookorbit/types';
import { isContentFilterEmpty } from '@bookorbit/types';

import { LibraryScopeService } from '../../common/library-scope/library-scope.service';
import { visibleIdsOrAllForPlace } from '../../common/library-visibility/library-visibility';
import type { RequestUser } from '../../common/types/request-user';
import { addDateKeyDays } from '../../common/utils/reading-daily-stats.utils';
import { isDateKey, isValidTimeZone, resolveTimeZone, toDateKeyInTimeZone } from '../../common/utils/timezone.utils';
import { UserStatisticsService } from '../user-statistics/user-statistics.service';
import type { ReadingTimelineDayDto, ReadingTimelineDaysDto, ReadingTimelineFilterDto } from './dto/reading-timeline-query.dto';
import { ReadingTimelineRepository, secondsByDay, type TimelineScope } from './reading-timeline.repository';
import { buildTimelineCalendar } from './timeline-calendar';
import { buildTimelineDays, type TimelineRange } from './timeline-days';

const DEFAULT_DAYS = 14;
const DEFAULT_ORDER: ReadingTimelineOrder = 'newest';
const ALL_TIME: TimelineRange = { from: null, to: null };

/** The last day that can be written has no day after it, which every range here needs. */
const isTimelineDay = (value: string) => isDateKey(value) && value < '9999-12-31';

const beforeCursor = (cursor: string | null) => (cursor === null ? null : addDateKeyDays(cursor, -1));
const afterCursor = (cursor: string | null) => (cursor === null ? null : addDateKeyDays(cursor, 1));

/** Books an answer names: those of its sittings, and those only a line of the day mentions. */
function bookIdsOf(days: readonly ReadingTimelineDay[]): number[] {
  const ids = new Set<number>();
  for (const day of days) {
    for (const sitting of [...day.sittings, ...(day.brief?.sittings ?? []), ...day.highlights, ...day.journal]) ids.add(sitting.bookId);
    for (const milestone of day.milestones) if (milestone.bookId !== null) ids.add(milestone.bookId);
    for (const bookId of day.more?.bookIds ?? []) ids.add(bookId);
  }
  return [...ids];
}

@Injectable()
export class ReadingTimelineService {
  constructor(
    private readonly repo: ReadingTimelineRepository,
    private readonly libraryScope: LibraryScopeService,
    private readonly statistics: UserStatisticsService,
  ) {}

  /** The same reader's view as History: one title shown on its own ignores the libraries hidden from Statistics. */
  private async scope(user: RequestUser, filter: ReadingTimelineFilterDto): Promise<TimelineScope> {
    const { libraryId, bookId, medium = null, device = null, search = null } = filter;
    const visible =
      bookId === undefined
        ? await visibleIdsOrAllForPlace(this.libraryScope, user, 'stats', libraryId === undefined ? undefined : [libraryId])
        : await this.libraryScope.visibleIdsOrAll(user);
    const contentFilters = user.isSuperuser || isContentFilterEmpty(user.contentFilters) ? undefined : user.contentFilters;
    const narrowed = bookId !== undefined || search !== null || medium !== null || device !== null;
    const achievementsEnabled = (user.settings?.achievementPreferences as { enabled?: unknown } | undefined)?.enabled !== false;
    return {
      userId: user.id,
      timeZone: resolveTimeZone(user.settings?.timezone),
      libraryIds: libraryId === undefined ? visible : visible === null || visible.includes(libraryId) ? [libraryId] : [],
      contentFilters,
      search,
      searchBookIds: search === null ? null : await this.repo.findSearchBookIds(user.id, search),
      bookIds: bookId === undefined ? null : await this.repo.findTitleBookIds(bookId),
      medium,
      device,
      notes: medium === null && device === null,
      achievements: achievementsEnabled && !narrowed && libraryId === undefined,
      // A restricted account must not learn that something it may not see was read that day. While the totals
      // are being cut in a new time zone, they differ from the sessions without any book being removed.
      removed: !narrowed && contentFilters === undefined && !this.statistics.isRebuildingDailyStats(user.id),
    };
  }

  async days(user: RequestUser, query: ReadingTimelineDaysDto): Promise<ReadingTimelineDaysPage> {
    const cursor = query.cursor ?? null;
    if (cursor !== null && !isTimelineDay(cursor)) throw new BadRequestException('Invalid timeline day');
    const order = query.order ?? DEFAULT_ORDER;
    const limit = query.limit ?? DEFAULT_DAYS;
    const scope = await this.scope(user, query);

    const found = await this.repo.nextDays(scope, order, cursor, limit + 1);
    const nextCursor = found.length > limit ? found[limit - 1]! : null;
    // The range reaches from the cursor to the last day found, and past it at the end of the list: the days
    // in between may hold the far side of a session that ran past midnight.
    const range = order === 'newest' ? { from: nextCursor, to: beforeCursor(cursor) } : { from: afterCursor(cursor), to: nextCursor };
    const days = buildTimelineDays(await this.repo.loadRange(scope, range), { timeZone: scope.timeZone, range, order });
    return { timezone: scope.timeZone, days, books: await this.repo.findBooks(bookIdsOf(days)), nextCursor };
  }

  async day(user: RequestUser, day: string, query: ReadingTimelineDayDto): Promise<ReadingTimelineDayResponse> {
    if (!isTimelineDay(day)) throw new BadRequestException('Invalid timeline day');
    const scope = await this.scope(user, query);
    const range = { from: day, to: day };
    const days = buildTimelineDays(await this.repo.loadRange(scope, range), {
      timeZone: scope.timeZone,
      range,
      order: query.order ?? DEFAULT_ORDER,
      full: true,
    });
    return { timezone: scope.timeZone, day: days[0] ?? null, books: await this.repo.findBooks(bookIdsOf(days)) };
  }

  async calendar(user: RequestUser, query: ReadingTimelineFilterDto): Promise<ReadingTimelineCalendar> {
    const scope = await this.scope(user, query);
    const [groups, notes] = await Promise.all([this.repo.findCalendarGroups(scope, ALL_TIME), this.repo.findCalendarNotes(scope)]);
    const removed = scope.removed ? await this.repo.findRemovedSeconds(scope, ALL_TIME, secondsByDay(groups)) : new Map<string, number>();
    const zone = user.settings?.timezone;
    return {
      timezone: scope.timeZone,
      timezoneSet: typeof zone === 'string' && zone.trim() !== '' && isValidTimeZone(zone.trim()),
      today: toDateKeyInTimeZone(new Date(), scope.timeZone),
      ...buildTimelineCalendar(groups, notes, removed),
    };
  }
}
