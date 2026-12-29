import { Injectable } from '@nestjs/common';
import { Permission, WIDGET_TYPE, type GetStartedStepId, type GetStartedWidgetData, type WidgetType } from '@bookorbit/types';

import { withoutHiddenLibraries } from '../../common/library-visibility/library-visibility';
import type { RequestUser } from '../../common/types/request-user';
import { LibraryService } from '../library/library.service';
import { resolveDashboardLibraryIds } from './dashboard-library-scope';
import { DashboardBookWidgetRepository } from './dashboard-book-widget.repository';
import { DashboardBookWidgetService } from './dashboard-book-widget.service';
import { DashboardRepository } from './dashboard.repository';
import { DashboardWidgetService } from './dashboard-widget.service';

/** An account this old has found its way around. */
const NEW_ACCOUNT_DAYS = 30;

/** What a reader has not done yet, so the dashboard can leave out what would be empty and offer the first steps. */
@Injectable()
export class DashboardStartService {
  constructor(
    private readonly repository: DashboardBookWidgetRepository,
    private readonly shelves: DashboardRepository,
    private readonly widgets: DashboardWidgetService,
    private readonly bookWidgets: DashboardBookWidgetService,
    private readonly libraryService: LibraryService,
  ) {}

  async getGetStarted(user: RequestUser): Promise<GetStartedWidgetData> {
    const accessible = resolveDashboardLibraryIds(await this.libraryService.findAccessibleLibraryIds(user), user);
    const libraryIds = withoutHiddenLibraries(accessible, user, 'shelves');
    const contentFilters = user.isSuperuser ? undefined : user.contentFilters;

    // The widgets asked here are ones the same page draws, so their answers come from, or fill, the same caches.
    const [start, goal, open, highlight, { series }, reading, listening] = await Promise.all([
      this.repository.getReaderStart(user.id, new Date(Date.now() - NEW_ACCOUNT_DAYS * 86_400_000)),
      this.widgets.getReadingGoal(user),
      this.widgets.getCurrentlyReading(user),
      this.widgets.getHighlightWithOthers(user),
      this.bookWidgets.getYourSeries(user),
      this.shelves.countContinueReadingBooks(libraryIds, user.id, contentFilters),
      this.shelves.countContinueListeningBooks(libraryIds, user.id, contentFilters),
    ]);

    const hasOpenBook = open.books.length > 0;
    const isEmpty: Partial<Record<WidgetType, boolean>> = {
      [WIDGET_TYPE.CURRENTLY_READING]: !hasOpenBook,
      [WIDGET_TYPE.WHERE_WERE_WE]: !hasOpenBook,
      [WIDGET_TYPE.YOUR_WEEK]: !start.hasRead,
      [WIDGET_TYPE.READING_STREAK]: !start.hasRead,
      [WIDGET_TYPE.HIGHLIGHT_OF_THE_DAY]: highlight === null,
      [WIDGET_TYPE.YOUR_SERIES]: series.length === 0,
    };
    const steps: [GetStartedStepId, boolean, boolean?][] = [
      ['open-book', hasOpenBook || start.hasRead],
      ['set-goal', goal.goalBooks !== null],
      ['connect-device', start.hasDevice, this.maySync(user)],
      ['use-app', start.hasApp],
    ];

    return {
      steps: start.isNew ? steps.flatMap(([id, done, offered = true]) => (offered ? [{ id, done }] : [])) : [],
      waiting: (Object.keys(isEmpty) as WidgetType[]).filter((type) => isEmpty[type]),
      openBooks: { reading, listening },
    };
  }

  private maySync(user: RequestUser): boolean {
    return user.isSuperuser || user.permissions.includes(Permission.KoboSync) || user.permissions.includes(Permission.KoreaderSync);
  }
}
