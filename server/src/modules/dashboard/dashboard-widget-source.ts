import { OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { LibraryVisibilityPlace } from '@bookorbit/types';

import { StatsCache } from '../../common/cache/stats-cache';
import { withoutHiddenLibraries } from '../../common/library-visibility/library-visibility';
import { principalCacheKey, type RequestUser } from '../../common/types/request-user';
import { BookCoverStore } from '../book-cover-store/book-cover-store.service';
import { LibraryService } from '../library/library.service';
import {
  READING_ATTEMPT_CHANGED,
  ReadingAttemptEventsService,
  type ReadingAttemptChangedPayload,
} from '../user-book-status/reading-attempt-events.service';
import { resolveReaderClock, type ReaderClock } from './dashboard-widget.calculations';
import { dashboardLibraryScopeCacheKey, resolveDashboardLibraryIds } from './dashboard-library-scope';

const DASHBOARD_LIVE_TTL_MS = 120_000;
const DASHBOARD_STALE_TTL_MS = 300_000;
const DASHBOARD_CACHE_MAX_ENTRIES = 200;

/**
 * What every service that answers dashboard widgets shares: the libraries in scope, the reader's
 * calendar, and caches that empty when the reader's attempts change.
 */
export abstract class DashboardWidgetSource implements OnModuleInit, OnModuleDestroy {
  protected readonly liveCache = new StatsCache({
    ttlMs: DASHBOARD_LIVE_TTL_MS,
    maxEntries: DASHBOARD_CACHE_MAX_ENTRIES,
  });
  protected readonly staleCache = new StatsCache({
    ttlMs: DASHBOARD_STALE_TTL_MS,
    maxEntries: DASHBOARD_CACHE_MAX_ENTRIES,
  });

  protected constructor(
    protected readonly libraryService: LibraryService,
    protected readonly readingAttemptEvents: ReadingAttemptEventsService,
    protected readonly coverStore: BookCoverStore,
  ) {}

  private readonly onReadingAttemptChanged = ({ userId }: ReadingAttemptChangedPayload): void => {
    if (userId === null) {
      this.liveCache.clear();
      this.staleCache.clear();
    } else this.clearCacheForUser(userId);
  };

  onModuleInit(): void {
    this.readingAttemptEvents.on(READING_ATTEMPT_CHANGED, this.onReadingAttemptChanged);
  }

  onModuleDestroy(): void {
    this.readingAttemptEvents.removeListener(READING_ATTEMPT_CHANGED, this.onReadingAttemptChanged);
  }

  clearCacheForUser(userId: number): void {
    const scopePrefix = `${userId}:`;
    this.liveCache.clearForScopePrefix(scopePrefix);
    this.staleCache.clearForScopePrefix(scopePrefix);
  }

  /**
   * Names the version each book's cover is requested by, so a changed cover is a new URL to every
   * cache. Runs after the cache read, on every request: a cached payload can be minutes old, and a
   * version taken from it would keep a changed cover looking unchanged for as long. It returns new
   * objects, because the cached ones are shared with other requests.
   */
  protected async withCoverVersions<T extends { bookId: number }>(rows: readonly T[]): Promise<Array<T & { coverVersion?: string }>> {
    const versions = await this.coverStore.versionsFor(rows.map((row) => row.bookId));
    return rows.map((row) => {
      const coverVersion = versions.get(row.bookId);
      return coverVersion === undefined ? row : { ...row, coverVersion };
    });
  }

  protected async withCoverVersion<T extends { bookId: number }>(row: T | null): Promise<(T & { coverVersion?: string }) | null> {
    if (!row) return null;
    const [stamped] = await this.withCoverVersions([row]);
    return stamped!;
  }

  protected getContentFilters(user: RequestUser) {
    return user.isSuperuser ? undefined : user.contentFilters;
  }

  protected cacheOwnerKey(user: RequestUser, libraryIds: readonly number[]): string {
    return principalCacheKey(user, `${user.id}:${dashboardLibraryScopeCacheKey(libraryIds)}`);
  }

  protected async getLibraryIds(user: RequestUser, place?: LibraryVisibilityPlace): Promise<number[]> {
    const libraryIds = resolveDashboardLibraryIds(await this.libraryService.findAccessibleLibraryIds(user), user);
    return place ? withoutHiddenLibraries(libraryIds, user, place) : libraryIds;
  }

  protected readerClock(user: RequestUser): ReaderClock {
    return resolveReaderClock(user.settings?.timezone);
  }

  /**
   * Cache key for a widget whose answer depends on the reader's calendar. Carrying the local day
   * means an entry cached before the reader's midnight is never served after it, and carrying the
   * zone means a changed timezone setting is not answered from the old zone's entry.
   */
  protected calendarCacheKey(widget: string, clock: ReaderClock): string {
    return `${widget}:${clock.timeZone}:${clock.today}`;
  }
}
