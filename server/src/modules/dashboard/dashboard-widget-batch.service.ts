import { Injectable, Logger } from '@nestjs/common';
import {
  DEFAULT_LOCALE,
  type DashboardWidgetBatchResponse,
  type DashboardWidgetBatchResult,
  type Locale,
  type WidgetDataByType,
  type WidgetType,
} from '@bookorbit/types';

import type { RequestUser } from '../../common/types/request-user';
import { mapWithConcurrency } from '../../common/utils/batch.utils';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { DashboardBookWidgetService } from './dashboard-book-widget.service';
import { DashboardIncomingService } from './dashboard-incoming.service';
import { DashboardRecapService } from './dashboard-recap.service';
import { DashboardStartService } from './dashboard-start.service';
import { DashboardWidgetService } from './dashboard-widget.service';

// Matches the scroller batch: enough to overlap query latency without flooding the connection pool.
const WIDGET_QUERY_CONCURRENCY = 3;

type WidgetLoaders = { [T in WidgetType]: (user: RequestUser, locale: Locale) => Promise<WidgetDataByType[T]> };

export interface WidgetBatchProgress {
  /** Called with each widget as it settles, in the order they settle. */
  onResult?: (result: DashboardWidgetBatchResult) => void;
  /** Once true, widgets that have not started are left out. */
  isCancelled?: () => boolean;
}

@Injectable()
export class DashboardWidgetBatchService {
  private readonly logger = new Logger(DashboardWidgetBatchService.name);

  constructor(
    private readonly widgets: DashboardWidgetService,
    private readonly bookWidgets: DashboardBookWidgetService,
    private readonly recaps: DashboardRecapService,
    private readonly incoming: DashboardIncomingService,
    private readonly start: DashboardStartService,
  ) {}

  private readonly loaders: WidgetLoaders = {
    'reading-goal': (user) => this.bookWidgets.getReadingGoal(user),
    'currently-reading': (user) => this.bookWidgets.getCurrentlyReading(user),
    'reading-streak': (user) => this.bookWidgets.getReadingStreak(user),
    'library-overview': (user) => this.widgets.getLibraryOverview(user),
    'highlight-of-the-day': (user) => this.widgets.getHighlightWithOthers(user),
    'monthly-challenge': async (user, locale) => this.bookWidgets.getMonthlyChallenge(user, await this.widgets.getMonthlyChallenge(user, locale)),
    'year-projection': (user) => this.widgets.getYearProjection(user),
    'neglected-gems': (user) => this.widgets.getNeglectedGems(user),
    'reading-dna': (user) => this.widgets.getReadingDna(user),
    'long-wait': (user) => this.widgets.getLongWait(user),
    'diversity-score': (user) => this.widgets.getDiversityScore(user),
    'reading-rhythm': (user) => this.widgets.getReadingRhythm(user),
    'time-to-read': (user) => this.bookWidgets.getTimeToRead(user),
    'pick-for-me': (user) => this.bookWidgets.getPickForMe(user),
    'your-week': (user) => this.bookWidgets.getYourWeek(user),
    'your-series': (user) => this.bookWidgets.getYourSeries(user),
    'your-authors': (user) => this.bookWidgets.getYourAuthors(user),
    'where-were-we': (user, locale) => this.recaps.getWhereWereWe(user, locale),
    'on-its-way': (user) => this.incoming.getOnItsWay(user),
    'get-started': (user) => this.start.getGetStarted(user),
  };

  clearCacheForUser(userId: number): void {
    this.widgets.clearCacheForUser(userId);
    this.bookWidgets.clearCacheForUser(userId);
  }

  /**
   * Resolves a whole dashboard's widgets over one request.
   *
   * A widget call each plus the shelves and the sidebar put a page load well past the six
   * connections a browser will open to one origin, and every widget fetches once on mount with no
   * retry, so a request lost in that crowd leaves a tile stuck on "Failed to load" for the life of
   * the page. Failures are reported per widget rather than failing the batch.
   */
  async getWidgets(
    types: readonly WidgetType[],
    user: RequestUser,
    locale: Locale = DEFAULT_LOCALE,
    { onResult, isCancelled }: WidgetBatchProgress = {},
  ): Promise<DashboardWidgetBatchResponse> {
    const startedAt = Date.now();
    this.logger.debug(`[dashboard.widget_batch] [start] userId=${user.id} widgetCount=${types.length} - widget batch started`);

    const settled = await mapWithConcurrency(types, WIDGET_QUERY_CONCURRENCY, async (type) => {
      if (isCancelled?.()) return null;
      const result = await this.loadWidget(type, user, locale);
      onResult?.(result);
      return result;
    });
    const items = settled.filter((item) => item !== null);

    const failedCount = items.filter((item) => item.failed).length;
    this.logger.debug(
      `[dashboard.widget_batch] [end] userId=${user.id} durationMs=${Date.now() - startedAt} widgetCount=${items.length} failedCount=${failedCount} - widget batch completed`,
    );

    return { items };
  }

  private async loadWidget(type: WidgetType, user: RequestUser, locale: Locale): Promise<DashboardWidgetBatchResult> {
    const startedAt = Date.now();
    try {
      return { type, data: await this.loaders[type](user, locale), failed: false };
    } catch (error) {
      const errorClass = error instanceof Error ? error.constructor.name : typeof error;
      const message = sanitizeLogValue(error instanceof Error ? error.message : error);
      this.logger.warn(
        `[dashboard.widget_query] [fail] userId=${user.id} type=${type} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${message}" - widget query failed`,
      );
      return { type, data: null, failed: true };
    }
  }
}
