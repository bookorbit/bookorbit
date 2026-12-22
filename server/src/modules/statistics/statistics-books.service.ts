import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { and, type SQL } from 'drizzle-orm';

import {
  formatStatisticsLens,
  parseStatisticsLens,
  statisticsLanguageKey,
  type BookQuery,
  type BooksPage,
  type JumpBucketsQuery,
  type JumpBucketsResponse,
  type StatisticsLens,
} from '@bookorbit/types';

import { LibraryScopeService } from '../../common/library-scope/library-scope.service';
import type { RequestUser } from '../../common/types/request-user';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import type { BookListingQuery, ResolvedBookListing } from '../book/book-listing.registry';
import { BookQueryBuilder } from '../book/book-query-builder.service';
import { BookService } from '../book/book.service';
import type { StatisticsBooksScopeDto } from './dto/statistics-books-scope.dto';
import { LibraryStatsRepository } from './library-stats.repository';
import { resolveStatisticsLibraryIds, statisticsBooksWhere, statisticsTimeZone } from './library-stats-scope';
import { statisticsLensCondition } from './statistics-lens.registry';

const SLOW_QUERY_MS = 500;

/**
 * The books behind a clicked Library Stats number: the lens's own condition over the libraries the
 * card counted, with the reader's filter, search and sort on top. Linked editions are never folded,
 * so the total equals the number clicked.
 */
@Injectable()
export class StatisticsBooksService {
  private readonly logger = new Logger(StatisticsBooksService.name);

  constructor(
    private readonly repo: LibraryStatsRepository,
    private readonly libraryScope: LibraryScopeService,
    private readonly queryBuilder: BookQueryBuilder,
    private readonly bookService: BookService,
  ) {}

  async queryBooks(user: RequestUser, scope: StatisticsBooksScopeDto, query: BookQuery): Promise<BooksPage> {
    const lens = this.parseLens(scope.lens);
    const start = Date.now();
    const where = await this.buildWhere(user, lens, scope.libraryIds, query);
    if (!where) return { items: [], total: 0, page: query.pagination.page, size: query.pagination.size };
    try {
      const result = await this.bookService.executeBooksQuery(user.id, where, this.unfolded(query), {
        seriesSelectionFilter: query.filter,
        viewer: user,
      });
      const durationMs = Date.now() - start;
      if (durationMs >= SLOW_QUERY_MS) {
        this.logger.warn(
          `[statistics.lens_books] [end] userId=${user.id} lens="${sanitizeLogValue(formatStatisticsLens(lens))}" total=${result.total} durationMs=${durationMs} - slow query`,
        );
      }
      return result;
    } catch (error) {
      this.logger.error(
        `[statistics.lens_books] [fail] userId=${user.id} lens="${sanitizeLogValue(formatStatisticsLens(lens))}" durationMs=${Date.now() - start} errorClass=${(error as Error).constructor?.name} - query failed`,
      );
      throw error;
    }
  }

  async queryJumpBuckets(user: RequestUser, scope: StatisticsBooksScopeDto, query: JumpBucketsQuery): Promise<JumpBucketsResponse> {
    const lens = this.parseLens(scope.lens);
    const where = await this.buildWhere(user, lens, scope.libraryIds, query);
    if (!where) return { buckets: [], total: 0, kind: 'letter', granularity: null };
    return this.bookService.executeJumpBucketsQuery(user.id, where, this.unfolded(query), statisticsTimeZone(user), {
      seriesSelectionFilter: query.filter,
    });
  }

  /** The books the lens's page lists, for a request that acts on all of them. */
  async resolveListing(user: RequestUser, scope: StatisticsBooksScopeDto, query: BookListingQuery): Promise<ResolvedBookListing | null> {
    const where = await this.buildWhere(user, this.parseLens(scope.lens), scope.libraryIds, query);
    return where ? { where, sort: query.sort } : null;
  }

  private parseLens(text: string | undefined): StatisticsLens {
    const lens = parseStatisticsLens(text);
    if (!lens) throw new BadRequestException('Invalid statistics lens');
    return lens;
  }

  /** The list never folds linked editions: each one counted on the card is listed. */
  private unfolded<T extends BookQuery>(query: T): T {
    return { ...query, collapseLinked: false };
  }

  /**
   * The lens over the Statistics libraries the reader asked for. Those libraries also bound how
   * series gaps are judged when the reader filters by them, as on the card that counted them.
   */
  private async buildWhere(
    user: RequestUser,
    lens: StatisticsLens,
    requested: number[] | undefined,
    query: Pick<BookQuery, 'filter' | 'q'>,
  ): Promise<SQL | null> {
    const libraryIds = await resolveStatisticsLibraryIds(this.libraryScope, user, requested);
    if (libraryIds.length === 0) return null;
    const timeZone = statisticsTimeZone(user);
    const languageSpellings = lens.kind === 'language' ? await this.languageSpellings(user, libraryIds, lens.key) : undefined;
    const where = statisticsBooksWhere(this.queryBuilder, user, libraryIds, { filter: query.filter, q: query.q });
    return and(where, statisticsLensCondition(lens, { userId: user.id, timeZone, languageSpellings }))!;
  }

  /**
   * Stored spellings in these libraries that fold to the key, found the way the languages card folds
   * them. For no key, the non-blank spellings that fold to no language.
   */
  private async languageSpellings(user: RequestUser, libraryIds: number[], key: string | null): Promise<string[]> {
    const rows = await this.repo.languageSpellings({
      where: statisticsBooksWhere(this.queryBuilder, user, libraryIds),
      lens: { userId: user.id, timeZone: statisticsTimeZone(user) },
    });
    return rows.filter((row) => statisticsLanguageKey(row.spelling) === key).map((row) => row.spelling);
  }
}
