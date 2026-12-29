import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, inArray, isNotNull, isNull, sql, type SQL } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import type { ContentFilterRules } from '@bookorbit/types';

import { DB } from '../../db';
import * as schema from '../../db/schema';
import { bookGenres, bookMetadata, books, genres } from '../../db/schema';
import { buildContentFilterClauses } from '../../common/utils/content-filter-sql.utils';

type Db = NodePgDatabase<typeof schema>;

@Injectable()
export class StatisticsRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  private intersectLibraryIds(accessible: number[] | null, requested: number[] | number | undefined): number[] | null {
    const requestedIds = Array.isArray(requested) ? requested : requested == null ? [] : [requested];
    if (requestedIds.length === 0) return accessible;
    if (accessible === null) return requestedIds;
    const set = new Set(accessible);
    return requestedIds.filter((id) => set.has(id));
  }

  private libraryFilter(libraryIds: number[] | null) {
    if (libraryIds === null) return undefined;
    if (libraryIds.length === 0) return sql`false`;
    return inArray(books.libraryId, libraryIds);
  }

  private contentFilterClauses(isSuperuser: boolean, contentFilters?: ContentFilterRules): SQL[] {
    if (isSuperuser || !contentFilters) return [];
    return buildContentFilterClauses(contentFilters, this.db);
  }

  private resolveOptionalFilters(contentFilters?: ContentFilterRules | number[], filterLibraryIds?: number[]) {
    if (Array.isArray(contentFilters)) {
      return { contentFilters: undefined, filterLibraryIds: contentFilters };
    }
    return { contentFilters, filterLibraryIds };
  }

  async metadataScoreDistribution(
    accessibleLibraryIds: number[] | null,
    isSuperuser: boolean,
    contentFilters?: ContentFilterRules | number[],
    filterLibraryIds?: number[],
  ) {
    const accessible = accessibleLibraryIds;
    const { contentFilters: resolvedContentFilters, filterLibraryIds: resolvedFilterLibraryIds } = this.resolveOptionalFilters(
      contentFilters,
      filterLibraryIds,
    );
    const filter = this.libraryFilter(this.intersectLibraryIds(accessible, resolvedFilterLibraryIds));
    const cfClauses = this.contentFilterClauses(isSuperuser, resolvedContentFilters);

    const bucketExpr = sql`(least(floor(${bookMetadata.metadataScore} / 10.0), 9) * 10)`;

    const [bins, [unknown], [percentiles]] = await Promise.all([
      this.db
        .select({
          minScore: sql<number>`${bucketExpr}::int`,
          count: sql<number>`count(*)::int`,
        })
        .from(books)
        .innerJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
        .where(and(isNotNull(bookMetadata.metadataScore), filter, ...cfClauses))
        .groupBy(bucketExpr)
        .orderBy(bucketExpr),
      this.db
        .select({
          unknownCount: sql<number>`count(*)::int`,
        })
        .from(books)
        .leftJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
        .where(and(isNull(bookMetadata.metadataScore), filter, ...cfClauses)),
      this.db
        .select({
          totalCount: sql<number>`count(*)::int`,
          percentile25: sql<number | null>`percentile_cont(0.25) within group (order by ${bookMetadata.metadataScore})::float`,
          percentile50: sql<number | null>`percentile_cont(0.5) within group (order by ${bookMetadata.metadataScore})::float`,
          percentile75: sql<number | null>`percentile_cont(0.75) within group (order by ${bookMetadata.metadataScore})::float`,
          percentile90: sql<number | null>`percentile_cont(0.9) within group (order by ${bookMetadata.metadataScore})::float`,
        })
        .from(books)
        .innerJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
        .where(and(isNotNull(bookMetadata.metadataScore), filter, ...cfClauses)),
    ]);

    return {
      bins,
      unknownCount: unknown?.unknownCount ?? 0,
      totalCount: percentiles?.totalCount ?? 0,
      percentile25: percentiles?.percentile25 ?? null,
      percentile50: percentiles?.percentile50 ?? null,
      percentile75: percentiles?.percentile75 ?? null,
      percentile90: percentiles?.percentile90 ?? null,
    };
  }

  async genreDistribution(
    accessibleLibraryIds: number[] | null,
    isSuperuser: boolean,
    contentFilters?: ContentFilterRules | number[],
    filterLibraryIds?: number[],
  ) {
    const accessible = accessibleLibraryIds;
    const { contentFilters: resolvedContentFilters, filterLibraryIds: resolvedFilterLibraryIds } = this.resolveOptionalFilters(
      contentFilters,
      filterLibraryIds,
    );
    const filter = this.libraryFilter(this.intersectLibraryIds(accessible, resolvedFilterLibraryIds));
    const cfClauses = this.contentFilterClauses(isSuperuser, resolvedContentFilters);

    const items = await this.db
      .select({
        id: genres.id,
        genre: genres.name,
        count: sql<number>`count(distinct ${bookGenres.bookId})::int`,
      })
      .from(bookGenres)
      .innerJoin(genres, eq(genres.id, bookGenres.genreId))
      .innerJoin(books, eq(books.id, bookGenres.bookId))
      .where(and(filter, ...cfClauses))
      .groupBy(genres.id, genres.name)
      .orderBy(desc(sql<number>`count(distinct ${bookGenres.bookId})`));

    const [{ unknownCount }] = await this.db
      .select({ unknownCount: sql<number>`count(distinct ${books.id})::int` })
      .from(books)
      .leftJoin(bookGenres, eq(bookGenres.bookId, books.id))
      .where(and(isNull(bookGenres.genreId), filter, ...cfClauses));

    return { items, unknownCount };
  }
}
