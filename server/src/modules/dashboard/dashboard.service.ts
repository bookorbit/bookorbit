import { BadRequestException, Injectable, Logger } from '@nestjs/common';

import type { BookCard, DashboardIssueStack, DashboardScrollerBatchResponse, DashboardScrollerResponse } from '@bookorbit/types';
import { withoutHiddenLibraries } from '../../common/library-visibility/library-visibility';
import type { RequestUser } from '../../common/types/request-user';
import { mapWithConcurrency } from '../../common/utils/batch.utils';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { BookReadService } from '../book/book-read.service';
import { BookCoverStore } from '../book-cover-store/book-cover-store.service';
import { assembleBookCards, type CardSeriesMembershipRow } from '../book/utils/assemble-book-cards';
import { CollectionService } from '../collection/collection.service';
import { SmartScopeService } from '../smart-scope/smart-scope.service';
import { LibraryService } from '../library/library.service';
import { stackArrivals } from './dashboard-arrivals.calculations';
import { DashboardRepository, type ScrollerSelectionOptions } from './dashboard.repository';
import { resolveDashboardLibraryIds, scrollerLibraryIds } from './dashboard-library-scope';
import { DASHBOARD_SCROLLER_MAX_LIMIT, type DashboardScrollerBatchDto, type DashboardScrollerBatchItemDto } from './dto/dashboard-scroller-batch.dto';
import { ScrollerType, type LibraryScrollerType } from './dto/scroller-type.enum';

const SCROLLER_QUERY_CONCURRENCY = 3;
/** Far enough back to see past a large magazine import to the books that came before it. */
const RECENT_ARRIVALS_SCAN_LIMIT = 1_000;

/** Shelves have always answered without the series memberships of books. Only an issue needs them, to say which one of its magazine it is. */
function ofMagazineIssues(rows: CardSeriesMembershipRow[]): CardSeriesMembershipRow[] {
  const issues = new Set(rows.filter((row) => row.kind === 'periodical').map((row) => row.bookId));
  return rows.filter((row) => issues.has(row.bookId));
}

@Injectable()
export class DashboardService {
  private readonly logger = new Logger(DashboardService.name);

  constructor(
    private readonly dashboardRepo: DashboardRepository,
    private readonly bookReadService: BookReadService,
    private readonly libraryService: LibraryService,
    private readonly smartScopeService: SmartScopeService,
    private readonly coverStore: BookCoverStore,
    private readonly collectionService: CollectionService,
  ) {}

  private async loadCardsByIds(bookIds: number[], userId: number): Promise<BookCard[]> {
    if (bookIds.length === 0) return [];
    const { rows, authorRows, fileRows, genreRows, progressRows, statusRows, narratorRows, tagRows, seriesMembershipRows } =
      await this.bookReadService.findCardsByBookIds(bookIds, userId);
    const cards = assembleBookCards(
      rows,
      authorRows,
      fileRows,
      genreRows,
      progressRows,
      statusRows,
      narratorRows,
      tagRows,
      ofMagazineIssues(seriesMembershipRows),
    );
    await this.coverStore.enrichCardFaces(cards);
    const cardsById = new Map(cards.map((card) => [card.id, card]));
    return bookIds.map((id) => cardsById.get(id)).filter((card): card is BookCard => card != null);
  }

  async getScrollers(dto: DashboardScrollerBatchDto, user: RequestUser): Promise<DashboardScrollerBatchResponse> {
    const startedAt = Date.now();
    const requestIds = new Set(dto.items.map((item) => item.id));
    if (requestIds.size !== dto.items.length) throw new BadRequestException('Scroller batch item IDs must be unique');

    this.logger.debug(
      `[dashboard.scroller_batch] [start] userId=${user.id} shelfCount=${dto.items.length} concurrency=${SCROLLER_QUERY_CONCURRENCY} - scroller batch started`,
    );

    const accessibleLibraryIds = resolveDashboardLibraryIds(await this.libraryService.findAccessibleLibraryIds(user), user);
    const selections = await mapWithConcurrency(dto.items, SCROLLER_QUERY_CONCURRENCY, async (item) => {
      const selectionStartedAt = Date.now();
      try {
        const { bookIds, stacks } = await this.findBatchScrollerBooks(item, user, accessibleLibraryIds);
        return { item, bookIds, stacks, failed: false };
      } catch (error) {
        const errorClass = error instanceof Error ? error.constructor.name : typeof error;
        const message = sanitizeLogValue(error instanceof Error ? error.message : error);
        this.logger.warn(
          `[dashboard.scroller_query] [fail] userId=${user.id} type=${item.type} smartScopeId=${item.smartScopeId ?? 0} collectionId=${item.collectionId ?? 0} durationMs=${Date.now() - selectionStartedAt} errorClass=${errorClass} error="${message}" - scroller selection failed`,
        );
        return { item, bookIds: [] as number[], stacks: [] as DashboardIssueStack[], failed: true };
      }
    });

    const uniqueBookIds = [...new Set(selections.flatMap((selection) => selection.bookIds))];
    const hydrationStartedAt = Date.now();
    this.logger.debug(`[dashboard.card_hydration] [start] userId=${user.id} uniqueBookCount=${uniqueBookIds.length} - shared card hydration started`);
    let cards: BookCard[];
    try {
      cards = await this.loadCardsByIds(uniqueBookIds, user.id);
      this.logger.debug(
        `[dashboard.card_hydration] [end] userId=${user.id} uniqueBookCount=${uniqueBookIds.length} resultCount=${cards.length} durationMs=${Date.now() - hydrationStartedAt} - shared card hydration completed`,
      );
    } catch (error) {
      const errorClass = error instanceof Error ? error.constructor.name : typeof error;
      const message = sanitizeLogValue(error instanceof Error ? error.message : error);
      this.logger.warn(
        `[dashboard.card_hydration] [fail] userId=${user.id} uniqueBookCount=${uniqueBookIds.length} durationMs=${Date.now() - hydrationStartedAt} errorClass=${errorClass} error="${message}" - shared card hydration failed`,
      );
      throw error;
    }
    const cardsById = new Map(cards.map((card) => [card.id, card]));
    const items = selections.map(({ item, bookIds, stacks, failed }) => ({
      id: item.id,
      books: bookIds.map((id) => cardsById.get(id)).filter((card): card is BookCard => card != null),
      failed,
      ...(stacks.length > 0 ? { stacks } : {}),
    }));

    this.logger.debug(
      `[dashboard.scroller_batch] [end] userId=${user.id} shelfCount=${items.length} failedCount=${items.filter((item) => item.failed).length} uniqueBookCount=${uniqueBookIds.length} durationMs=${Date.now() - startedAt} - scroller batch completed`,
    );
    return { items };
  }

  private async findBatchScrollerBooks(
    item: DashboardScrollerBatchItemDto,
    user: RequestUser,
    accessibleLibraryIds: number[],
  ): Promise<{ bookIds: number[]; stacks: DashboardIssueStack[] }> {
    const startedAt = Date.now();
    this.logger.debug(
      `[dashboard.scroller_query] [start] userId=${user.id} type=${item.type} smartScopeId=${item.smartScopeId ?? 0} collectionId=${item.collectionId ?? 0} limit=${item.limit} - scroller selection started`,
    );

    let bookIds: number[];
    let stacks: DashboardIssueStack[] = [];
    if (item.type === ScrollerType.RECENTLY_ADDED && item.stackIssues) {
      const contentFilters = user.isSuperuser ? undefined : user.contentFilters;
      const arrivals = await this.dashboardRepo.findRecentArrivals(
        scrollerLibraryIds(item.type, accessibleLibraryIds, user),
        RECENT_ARRIVALS_SCAN_LIMIT,
        contentFilters,
      );
      ({ bookIds, stacks } = stackArrivals(arrivals, item.limit));
    } else if (item.type === ScrollerType.SMART_SCOPE) {
      const smartScopeId = this.assertSmartScopeId(item.smartScopeId);
      bookIds = await this.smartScopeService.executeSmartScopeBookIds(smartScopeId, user, item.limit, accessibleLibraryIds);
    } else if (item.type === ScrollerType.COLLECTION) {
      const collectionId = this.assertCollectionId(item.collectionId);
      bookIds = await this.collectionService.findShelfBookIds(collectionId, user, item.limit, accessibleLibraryIds);
    } else {
      bookIds = await this.findScrollerBookIdsForLibraries(item.type, user, item.limit, accessibleLibraryIds);
    }

    this.logger.debug(
      `[dashboard.scroller_query] [end] userId=${user.id} type=${item.type} smartScopeId=${item.smartScopeId ?? 0} collectionId=${item.collectionId ?? 0} resultCount=${bookIds.length} durationMs=${Date.now() - startedAt} - scroller selection completed`,
    );
    return { bookIds, stacks };
  }

  async getScroller(
    type: ScrollerType,
    user: RequestUser,
    limit: number,
    smartScopeId?: number,
    collectionId?: number,
  ): Promise<DashboardScrollerResponse> {
    const clampedLimit = Math.min(Math.max(1, limit), DASHBOARD_SCROLLER_MAX_LIMIT);

    if (type === ScrollerType.SMART_SCOPE) {
      const resolvedSmartScopeId = this.assertSmartScopeId(smartScopeId);
      const accessibleLibraryIds = resolveDashboardLibraryIds(await this.libraryService.findAccessibleLibraryIds(user), user);
      const result = await this.smartScopeService.executeSmartScope(resolvedSmartScopeId, user, 0, clampedLimit, undefined, accessibleLibraryIds);
      return { books: result.items, total: result.total };
    }

    if (type === ScrollerType.COLLECTION) {
      const resolvedCollectionId = this.assertCollectionId(collectionId);
      const accessibleLibraryIds = resolveDashboardLibraryIds(await this.libraryService.findAccessibleLibraryIds(user), user);
      const result = await this.collectionService.findShelfBooks(resolvedCollectionId, user, clampedLimit, accessibleLibraryIds);
      return { books: result.items, total: result.total };
    }

    // Resolved once and handed to both halves. The selection and the count have to agree about
    // which libraries are in play, and asking twice invites them to disagree.
    const accessibleLibraryIds = resolveDashboardLibraryIds(await this.libraryService.findAccessibleLibraryIds(user), user);
    const bookIds = await this.findScrollerBookIdsForLibraries(type, user, clampedLimit, accessibleLibraryIds);
    const [books, total] = await Promise.all([this.loadCardsByIds(bookIds, user.id), this.countScroller(type, user, accessibleLibraryIds)]);

    return { books, total };
  }

  /**
   * How many books the shelf could have drawn from, or null where the answer is not worth its
   * query. See `DashboardScrollerResponse.total`: `up-next-in-series` would have to materialise its
   * recursive CTE in full, and `random` would anti-join the whole library to size a pool it only
   * ever samples. Neither shelf is asked, and neither guesses.
   */
  private async countScroller(type: LibraryScrollerType, user: RequestUser, dashboardLibraryIds: number[]): Promise<number | null> {
    const accessibleLibraryIds = scrollerLibraryIds(type, dashboardLibraryIds, user);
    if (accessibleLibraryIds.length === 0) return 0;

    const contentFilters = user.isSuperuser ? undefined : user.contentFilters;
    switch (type) {
      // Not the whole library, which is what this shelf could technically return. See
      // `countBooksAddedThisMonth`: a recency shelf is only interesting for how much is new.
      case ScrollerType.RECENTLY_ADDED:
        return this.dashboardRepo.countBooksAddedThisMonth(accessibleLibraryIds, contentFilters);
      case ScrollerType.CONTINUE_READING:
        return this.dashboardRepo.countContinueReadingBooks(accessibleLibraryIds, user.id, contentFilters);
      case ScrollerType.CONTINUE_LISTENING:
        return this.dashboardRepo.countContinueListeningBooks(accessibleLibraryIds, user.id, contentFilters);
      case ScrollerType.WANT_TO_READ:
        return this.dashboardRepo.countWantToReadBooks(accessibleLibraryIds, user.id, contentFilters);
      case ScrollerType.UP_NEXT_IN_SERIES:
      case ScrollerType.RANDOM:
        return null;
    }
  }

  discoveryLibraryIds(user: RequestUser, accessibleLibraryIds: number[]): number[] {
    return withoutHiddenLibraries(resolveDashboardLibraryIds(accessibleLibraryIds, user), user, 'shelves');
  }

  // Book-id selection without web card assembly lets other clients shape the
  // same rows. Smart scopes and collections stay separate because they have their own access path.
  async getScrollerBookIds(type: LibraryScrollerType, user: RequestUser, limit: number, options: ScrollerSelectionOptions = {}): Promise<number[]> {
    const accessibleLibraryIds = resolveDashboardLibraryIds(await this.libraryService.findAccessibleLibraryIds(user), user);
    return this.findScrollerBookIdsForLibraries(
      type,
      user,
      Math.min(Math.max(1, limit), DASHBOARD_SCROLLER_MAX_LIMIT),
      accessibleLibraryIds,
      options,
    );
  }

  async getSmartScopeBookIds(
    smartScopeId: number | undefined,
    user: RequestUser,
    limit: number,
    options: ScrollerSelectionOptions = {},
  ): Promise<number[]> {
    const resolvedSmartScopeId = this.assertSmartScopeId(smartScopeId);
    const accessibleLibraryIds = resolveDashboardLibraryIds(await this.libraryService.findAccessibleLibraryIds(user), user);
    return this.smartScopeService.executeSmartScopeBookIds(
      resolvedSmartScopeId,
      user,
      Math.min(Math.max(1, limit), DASHBOARD_SCROLLER_MAX_LIMIT),
      accessibleLibraryIds,
      options,
    );
  }

  private assertSmartScopeId(smartScopeId?: number): number {
    if (!smartScopeId || smartScopeId <= 0) {
      throw new BadRequestException('smartScopeId is required and must be a positive integer when scroller type is smartScope');
    }
    return smartScopeId;
  }

  private assertCollectionId(collectionId?: number): number {
    if (!collectionId || collectionId <= 0) {
      throw new BadRequestException('collectionId is required and must be a positive integer when scroller type is collection');
    }
    return collectionId;
  }

  private async findScrollerBookIdsForLibraries(
    type: LibraryScrollerType,
    user: RequestUser,
    clampedLimit: number,
    dashboardLibraryIds: number[],
    options: ScrollerSelectionOptions = {},
  ): Promise<number[]> {
    const accessibleLibraryIds = scrollerLibraryIds(type, dashboardLibraryIds, user);
    if (accessibleLibraryIds.length === 0) return [];

    const contentFilters = user.isSuperuser ? undefined : user.contentFilters;
    switch (type) {
      case ScrollerType.RECENTLY_ADDED:
        return this.dashboardRepo.findRecentlyAddedBookIds(accessibleLibraryIds, clampedLimit, contentFilters, options);
      case ScrollerType.CONTINUE_READING:
        return this.dashboardRepo.findContinueReadingBookIds(accessibleLibraryIds, user.id, clampedLimit, contentFilters, options);
      case ScrollerType.CONTINUE_LISTENING:
        return this.dashboardRepo.findContinueListeningBookIds(accessibleLibraryIds, user.id, clampedLimit, contentFilters, options);
      case ScrollerType.WANT_TO_READ:
        return this.dashboardRepo.findWantToReadBookIds(accessibleLibraryIds, user.id, clampedLimit, contentFilters, options);
      case ScrollerType.UP_NEXT_IN_SERIES:
        return this.dashboardRepo.findUpNextInSeriesBookIds(accessibleLibraryIds, user.id, clampedLimit, contentFilters, options);
      case ScrollerType.RANDOM:
        return this.dashboardRepo.findRandomBookIds(accessibleLibraryIds, user.id, clampedLimit, contentFilters, options);
    }
  }
}
