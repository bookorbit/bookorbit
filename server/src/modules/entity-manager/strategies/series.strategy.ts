import { bookTitleKey, keyOrderBy, seriesNameKey } from '../../../common/utils/title-order-sql.utils';
import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { SQL, and, asc, count, desc, eq, exists, inArray, notExists, or, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { SeriesKind } from '@bookorbit/types';

import { buildContentFilterClauses } from '../../../common/utils/content-filter-sql.utils';
import { accentInsensitiveIlike } from '../../../common/utils/accent-insensitive-search.utils';
import { normalizeMetadataText, normalizeMetadataTextKey } from '../../../common/utils/metadata-text-normalize.utils';
import { DB } from '../../../db';
import { carryManualSeriesSortName, refreshSeriesSortNames } from '../../../db/book-sort-title';
import * as schema from '../../../db/schema';
import { bookMetadata, books, bookSeries, bookSeriesMemberships } from '../../../db/schema';
import { carryMagazineNaming } from '../../../db/magazine-naming-sql';
import { syncIssueOrderDates } from '../../../db/series-order-date-sql';
import type {
  BrowseParams,
  BrowseResult,
  DeleteInput,
  EntityStrategy,
  MergeInput,
  RawCandidatePair,
  RenameInput,
  StrategyDeleteResult,
  StrategyMergeResult,
  StrategyRenameResult,
  StrategySplitResult,
  EntityBookScope,
} from './entity-strategy.interface';
import { buildEntityBookScopeClauses } from './entity-book-scope';

type Db = NodePgDatabase<typeof schema>;

function escapeLike(s: string): string {
  return s.replace(/[%_\\]/g, '\\$&');
}

function numericIds(ids: (number | string)[]): number[] {
  return [...new Set(ids.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0))];
}

function sqlNumberList(ids: number[]): SQL {
  return sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  );
}

@Injectable()
export class SeriesStrategy implements EntityStrategy {
  readonly entityType = 'series' as const;
  readonly isInline = false;

  constructor(@Inject(DB) private readonly db: Db) {}

  async findCandidatePairs(libraryIds: number[], minSimilarity: number): Promise<RawCandidatePair[]> {
    const scopedLibraryIds = numericIds(libraryIds);
    if (scopedLibraryIds.length === 0) return [];
    const similarityThreshold = Math.max(0.1, Math.min(1, minSimilarity));
    const libraryIdList = sqlNumberList(scopedLibraryIds);

    const rows = await this.db.transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('pg_trgm.similarity_threshold', ${similarityThreshold.toString()}, true)`);
      return tx.execute<{ idA: number; idB: number; nameA: string; nameB: string; simScore: number }>(sql`
        SELECT
          s1.id AS "idA",
          s2.id AS "idB",
          s1.name AS "nameA",
          s2.name AS "nameB",
          similarity(s1.name, s2.name) AS "simScore"
        FROM book_series s1
        JOIN book_series s2 ON s1.id < s2.id AND s1.kind = s2.kind AND s1.name % s2.name
        WHERE similarity(s1.name, s2.name) >= ${similarityThreshold}
          AND EXISTS (
            SELECT 1 FROM book_series_memberships bsm
            JOIN books b ON b.id = bsm.book_id
            WHERE bsm.series_id = s1.id AND b.library_id IN (${libraryIdList})
          )
          AND EXISTS (
            SELECT 1 FROM book_series_memberships bsm
            JOIN books b ON b.id = bsm.book_id
            WHERE bsm.series_id = s2.id AND b.library_id IN (${libraryIdList})
          )
        ORDER BY similarity(s1.name, s2.name) DESC
      `);
    });

    return rows.rows;
  }

  async getAllEntityIds(): Promise<number[]> {
    const rows = await this.db.select({ id: bookSeries.id }).from(bookSeries).orderBy(bookSeries.id);
    return rows.map((row) => row.id);
  }

  async computeCandidatePairsForBatch(outerIds: number[], minSimilarity: number): Promise<RawCandidatePair[]> {
    const batchIds = numericIds(outerIds);
    if (batchIds.length === 0) return [];
    const similarityThreshold = Math.max(0.1, Math.min(1, minSimilarity));
    const batchIdList = sqlNumberList(batchIds);

    const rows = await this.db.transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('pg_trgm.similarity_threshold', ${similarityThreshold.toString()}, true)`);
      return tx.execute<{ idA: number; idB: number; nameA: string; nameB: string; simScore: number }>(sql`
        SELECT
          s1.id AS "idA",
          s2.id AS "idB",
          s1.name AS "nameA",
          s2.name AS "nameB",
          similarity(s1.name, s2.name) AS "simScore"
        FROM (SELECT id, name, kind FROM book_series WHERE id IN (${batchIdList})) s1
        JOIN book_series s2 ON s1.id < s2.id AND s1.kind = s2.kind AND s1.name % s2.name
        WHERE similarity(s1.name, s2.name) >= ${similarityThreshold}
      `);
    });

    return rows.rows;
  }

  async browse(params: BrowseParams): Promise<BrowseResult> {
    const filterClauses = params.contentFilters ? buildContentFilterClauses(params.contentFilters, this.db) : [];
    const bookSubquery =
      params.libraryIds.length > 0
        ? this.db
            .select({ id: books.id })
            .from(books)
            .where(and(inArray(books.libraryId, params.libraryIds), ...filterClauses))
        : null;
    const nameCondition = params.search ? (accentInsensitiveIlike(bookSeries.name, `%${escapeLike(params.search)}%`) as never) : undefined;
    const joinCondition = bookSubquery
      ? and(eq(bookSeriesMemberships.seriesId, bookSeries.id), inArray(bookSeriesMemberships.bookId, bookSubquery))
      : and(eq(bookSeriesMemberships.seriesId, bookSeries.id), sql`false`);
    const bookCountExpr = sql<number>`count(distinct ${bookSeriesMemberships.bookId})::int`;

    const hasScopedBooks = bookSubquery
      ? exists(
          this.db
            .select({ one: sql`1` })
            .from(bookSeriesMemberships)
            .where(and(eq(bookSeriesMemberships.seriesId, bookSeries.id), inArray(bookSeriesMemberships.bookId, bookSubquery))),
        )
      : undefined;
    const isGloballyEmpty = notExists(
      this.db
        .select({ one: sql`1` })
        .from(bookSeriesMemberships)
        .where(eq(bookSeriesMemberships.seriesId, bookSeries.id)),
    );
    const visibilityCondition =
      params.bookCount === 'empty' ? isGloballyEmpty : hasScopedBooks ? or(hasScopedBooks, isGloballyEmpty) : isGloballyEmpty;

    const countQuery = this.db
      .select({ total: sql<number>`count(distinct ${bookSeries.id})::int` })
      .from(bookSeries)
      .where(and(nameCondition, visibilityCondition));

    const itemQuery = this.db
      .select({ id: bookSeries.id, name: bookSeries.name, bookCount: bookCountExpr })
      .from(bookSeries)
      .leftJoin(bookSeriesMemberships, joinCondition)
      .where(and(nameCondition, visibilityCondition))
      .groupBy(bookSeries.id, bookSeries.name)
      .$dynamic();

    const nameOrder = keyOrderBy(seriesNameKey(params.titleOrder), params.sortOrder === 'asc' ? 'ASC' : 'DESC');
    itemQuery
      .orderBy(
        ...(params.sortBy === 'bookCount' ? [params.sortOrder === 'asc' ? asc(bookCountExpr) : desc(bookCountExpr)] : []),
        nameOrder,
        asc(bookSeries.id),
      )
      .limit(params.pageSize)
      .offset((params.page - 1) * params.pageSize);

    const [countResult, itemRows] = await Promise.all([countQuery, itemQuery]);

    return {
      items: itemRows.map((row) => ({ id: row.id, name: row.name, bookCount: row.bookCount })),
      total: countResult[0]?.total ?? 0,
    };
  }

  async merge(input: MergeInput): Promise<StrategyMergeResult> {
    const targetId = Number(input.targetId);
    const sourceIds = numericIds(input.sourceIds).filter((id) => id !== targetId);
    if (!Number.isInteger(targetId) || targetId <= 0 || sourceIds.length === 0) return { affectedBookIds: [] };

    const target = await this.findEntityById(targetId);
    if (!target) throw new NotFoundException('series not found');

    const affectedBookIds = await this.findAffectedBookIdsInLibraries(sourceIds, input.libraryIds);

    await this.db.transaction(async (tx) => {
      await this.mergeMemberships(sourceIds, targetId, affectedBookIds, tx as unknown as Db);
      await this.syncPrimaryMetadataForBooks(affectedBookIds, tx as unknown as Db);
      await this.deleteUnusedSeriesRows(sourceIds, tx as unknown as Db);
      await refreshSeriesSortNames(tx, [targetId, ...sourceIds]);
    });

    return { affectedBookIds };
  }

  async rename(input: RenameInput): Promise<StrategyRenameResult> {
    const entityId = Number(input.entityId);
    const current = await this.findEntityById(entityId);
    if (!current) throw new NotFoundException('series not found');

    const newName = normalizeMetadataText(input.newName);
    if (!newName) throw new BadRequestException('Name cannot be empty');

    const affectedBookIds = await this.findAffectedBookIdsInLibraries([entityId], input.libraryIds);
    if (affectedBookIds.length === 0 && (await this.hasMembers(entityId, this.db))) {
      return {
        oldName: current.name,
        affectedBookIds,
        wasImplicitMerge: false,
      };
    }

    // A new name only meets names of its own kind: a magazine never merges into a book series by being renamed.
    const target = await this.upsertSeries(newName, current.kind);
    const wasImplicitMerge = target.id !== entityId;

    await this.db.transaction(async (tx) => {
      // A target that already has members is another series being merged into, so its Sort Name stands.
      const joinsExisting = wasImplicitMerge && (await this.hasMembers(target.id, tx as unknown as Db));
      if (wasImplicitMerge) {
        if (!joinsExisting) await carryManualSeriesSortName(tx, entityId, target.id);
        await this.mergeMemberships([entityId], target.id, affectedBookIds, tx as unknown as Db);
      }
      await this.syncPrimaryMetadataForBooks(affectedBookIds, tx as unknown as Db);
      if (wasImplicitMerge) await this.deleteUnusedSeriesRows([entityId], tx as unknown as Db);
      await refreshSeriesSortNames(tx, [target.id, ...(wasImplicitMerge ? [entityId] : [])], { renamed: !wasImplicitMerge });
    });

    return {
      oldName: current.name,
      affectedBookIds,
      wasImplicitMerge,
      mergedEntityId: wasImplicitMerge ? target.id : undefined,
    };
  }

  /**
   * Gives the series another name and keeps the row, with its page and its settings. For a name no
   * other series has, and a series that no library outside `libraryIds` uses: `rename` has to leave
   * the row to those.
   */
  async renameRow(seriesId: number, newName: string, libraryIds: number[]): Promise<number[]> {
    const name = normalizeMetadataText(newName);
    const normalizedName = normalizeMetadataTextKey(name);
    if (!name || !normalizedName) throw new BadRequestException('Name cannot be empty');
    const affectedBookIds = await this.findAffectedBookIdsInLibraries([seriesId], libraryIds);
    await this.db.transaction(async (tx) => {
      await tx.update(bookSeries).set({ name, normalizedName, updatedAt: new Date() }).where(eq(bookSeries.id, seriesId));
      await this.syncPrimaryMetadataForBooks(affectedBookIds, tx as unknown as Db);
      await refreshSeriesSortNames(tx, [seriesId], { renamed: true });
    });
    return affectedBookIds;
  }

  async deleteEntity(input: DeleteInput): Promise<StrategyDeleteResult> {
    const entityId = Number(input.entityId);
    const entity = await this.findEntityById(entityId);
    if (!entity) throw new NotFoundException('series not found');

    const affectedBookIds = await this.findAffectedBookIdsInLibraries([entityId], input.libraryIds);
    if (affectedBookIds.length > 0) {
      await this.db.transaction(async (tx) => {
        await tx
          .delete(bookSeriesMemberships)
          .where(and(inArray(bookSeriesMemberships.bookId, affectedBookIds), eq(bookSeriesMemberships.seriesId, entityId)));
        await this.syncPrimaryMetadataForBooks(affectedBookIds, tx as unknown as Db);
        await this.deleteUnusedSeriesRows([entityId], tx as unknown as Db);
        await refreshSeriesSortNames(tx, [entityId]);
      });
    } else if (input.mode === 'hard') {
      await this.deleteUnusedSeriesRows([entityId], this.db);
    }

    return { name: entity.name, affectedBookIds };
  }

  async deleteMany(ids: (number | string)[], libraryIds: number[]): Promise<number[]> {
    const seriesIds = numericIds(ids);
    if (seriesIds.length === 0) return [];
    const affectedBookIds = await this.findAffectedBookIdsInLibraries(seriesIds, libraryIds);
    await this.db.transaction(async (tx) => {
      if (affectedBookIds.length > 0) {
        await tx
          .delete(bookSeriesMemberships)
          .where(and(inArray(bookSeriesMemberships.bookId, affectedBookIds), inArray(bookSeriesMemberships.seriesId, seriesIds)));
        await this.syncPrimaryMetadataForBooks(affectedBookIds, tx as unknown as Db);
      }
      await this.deleteUnusedSeriesRows(seriesIds, tx as unknown as Db);
      await refreshSeriesSortNames(tx, seriesIds);
    });
    return affectedBookIds;
  }

  /** Brings the books in line with series memberships that were written elsewhere. */
  async refreshBooks(bookIds: number[], seriesIds: number[], tx: Db): Promise<void> {
    await this.syncPrimaryMetadataForBooks(bookIds, tx);
    await refreshSeriesSortNames(tx, seriesIds);
  }

  split(): Promise<StrategySplitResult> {
    throw new BadRequestException('Split is not supported for series');
  }

  async findAffectedBookIds(ids: (number | string)[]): Promise<number[]> {
    const seriesIds = numericIds(ids);
    if (seriesIds.length === 0) return [];
    const rows = await this.db
      .select({ bookId: bookSeriesMemberships.bookId })
      .from(bookSeriesMemberships)
      .where(inArray(bookSeriesMemberships.seriesId, seriesIds));
    return [...new Set(rows.map((row) => row.bookId))];
  }

  async getBookCount(id: number | string, scope?: EntityBookScope): Promise<number> {
    if (scope) {
      const [row] = await this.db
        .select({ count: count() })
        .from(bookSeriesMemberships)
        .innerJoin(books, eq(books.id, bookSeriesMemberships.bookId))
        .where(and(eq(bookSeriesMemberships.seriesId, Number(id)), ...buildEntityBookScopeClauses(this.db, scope)));
      return row?.count ?? 0;
    }

    const [row] = await this.db
      .select({ count: count() })
      .from(bookSeriesMemberships)
      .where(eq(bookSeriesMemberships.seriesId, Number(id)));
    return row?.count ?? 0;
  }

  async getBookTitles(id: number | string, limit: number, scope?: EntityBookScope): Promise<string[]> {
    const baseQuery = this.db.select({ title: sql<string>`COALESCE(${bookMetadata.title}, 'Untitled')` }).from(bookSeriesMemberships);
    const rows = scope
      ? await baseQuery
          .innerJoin(books, eq(books.id, bookSeriesMemberships.bookId))
          .innerJoin(bookMetadata, eq(bookMetadata.bookId, bookSeriesMemberships.bookId))
          .where(and(eq(bookSeriesMemberships.seriesId, Number(id)), ...buildEntityBookScopeClauses(this.db, scope)))
          .orderBy(keyOrderBy(bookTitleKey(scope?.titleOrder), 'ASC'), asc(bookMetadata.bookId))
          .limit(limit)
      : await baseQuery
          .innerJoin(bookMetadata, eq(bookMetadata.bookId, bookSeriesMemberships.bookId))
          .where(eq(bookSeriesMemberships.seriesId, Number(id)))
          .orderBy(keyOrderBy(bookTitleKey(undefined), 'ASC'), asc(bookMetadata.bookId))
          .limit(limit);
    return rows.map((row) => row.title);
  }

  async findEntityById(id: number | string): Promise<{ id: number; name: string; kind: SeriesKind } | null> {
    const [row] = await this.db
      .select({ id: bookSeries.id, name: bookSeries.name, kind: bookSeries.kind })
      .from(bookSeries)
      .where(eq(bookSeries.id, Number(id)))
      .limit(1);
    return row ?? null;
  }

  private async upsertSeries(name: string, kind: SeriesKind): Promise<{ id: number; name: string }> {
    const displayName = normalizeMetadataText(name);
    const normalized = normalizeMetadataTextKey(displayName);
    if (!displayName || !normalized) throw new BadRequestException('Name cannot be empty');
    const [row] = await this.db
      .insert(bookSeries)
      .values({ name: displayName, normalizedName: normalized, kind })
      .onConflictDoUpdate({
        target: [bookSeries.normalizedName, bookSeries.kind],
        set: { name: displayName, updatedAt: new Date() },
      })
      .returning({ id: bookSeries.id, name: bookSeries.name });
    if (!row) throw new BadRequestException('Unable to resolve series');
    return row;
  }

  private async hasMembers(seriesId: number, db: Db): Promise<boolean> {
    const [row] = await db
      .select({ bookId: bookSeriesMemberships.bookId })
      .from(bookSeriesMemberships)
      .where(eq(bookSeriesMemberships.seriesId, seriesId))
      .limit(1);
    return row !== undefined;
  }

  private async findAffectedBookIdsInLibraries(seriesIds: number[], libraryIds: number[] | undefined): Promise<number[]> {
    if (seriesIds.length === 0 || !libraryIds || libraryIds.length === 0) return [];
    const rows = await this.db
      .select({ bookId: bookSeriesMemberships.bookId })
      .from(bookSeriesMemberships)
      .innerJoin(books, eq(books.id, bookSeriesMemberships.bookId))
      .where(and(inArray(bookSeriesMemberships.seriesId, seriesIds), inArray(books.libraryId, libraryIds)));
    return [...new Set(rows.map((row) => row.bookId))];
  }

  private async mergeMemberships(sourceIds: number[], targetId: number, affectedBookIds: number[], db: Db): Promise<void> {
    const sourceSeriesIds = numericIds(sourceIds);
    const bookIds = numericIds(affectedBookIds);
    if (sourceSeriesIds.length === 0 || bookIds.length === 0) return;
    const sourceIdList = sqlNumberList(sourceSeriesIds);
    const bookIdList = sqlNumberList(bookIds);

    await db.execute(sql`
      UPDATE book_series_memberships bsm
      SET series_id = ${targetId}, updated_at = now()
      WHERE bsm.book_id IN (${bookIdList})
        AND bsm.series_id IN (${sourceIdList})
        AND NOT EXISTS (
          SELECT 1
          FROM book_series_memberships existing
          WHERE existing.book_id = bsm.book_id
            AND existing.series_id = ${targetId}
        )
    `);

    await db.execute(sql`
      DELETE FROM book_series_memberships
      WHERE book_id IN (${bookIdList})
        AND series_id IN (${sourceIdList})
    `);

    await carryMagazineNaming(db, sourceSeriesIds, targetId);
    await this.renumberMemberships(bookIds, db);
  }

  private async renumberMemberships(bookIds: number[], db: Db): Promise<void> {
    const scopedBookIds = numericIds(bookIds);
    if (scopedBookIds.length === 0) return;
    const bookIdList = sqlNumberList(scopedBookIds);

    await db.execute(sql`
      UPDATE book_series_memberships
      SET display_order = display_order + 100000
      WHERE book_id IN (${bookIdList})
    `);

    await db.execute(sql`
      WITH ranked AS (
        SELECT
          book_id,
          series_id,
          row_number() OVER (PARTITION BY book_id ORDER BY display_order ASC, series_id ASC) - 1 AS next_display_order
        FROM book_series_memberships
        WHERE book_id IN (${bookIdList})
      )
      UPDATE book_series_memberships bsm
      SET display_order = ranked.next_display_order,
          updated_at = now()
      FROM ranked
      WHERE bsm.book_id = ranked.book_id
        AND bsm.series_id = ranked.series_id
    `);
  }

  private async syncPrimaryMetadataForBooks(bookIds: number[], db: Db): Promise<void> {
    const scopedBookIds = numericIds(bookIds);
    if (scopedBookIds.length === 0) return;
    const bookIdList = sqlNumberList(scopedBookIds);

    await this.renumberMemberships(scopedBookIds, db);

    await db.execute(sql`
      UPDATE book_metadata bm
      SET series_id = bsm.series_id,
          series_name = bs.name,
          series_index = bsm.series_index,
          series_unit = bsm.series_unit,
          series_volume_index = bsm.series_volume_index,
          series_order_date = NULL,
          updated_at = now()
      FROM book_series_memberships bsm
      JOIN book_series bs ON bs.id = bsm.series_id
      WHERE bm.book_id = bsm.book_id
        AND bsm.display_order = 0
        AND bm.book_id IN (${bookIdList})
    `);

    await db.execute(sql`
      UPDATE book_metadata bm
      SET series_id = NULL,
          series_name = NULL,
          series_index = NULL,
          series_unit = NULL,
          series_volume_index = NULL,
          series_order_date = NULL,
          updated_at = now()
      WHERE bm.book_id IN (${bookIdList})
        AND NOT EXISTS (
          SELECT 1
          FROM book_series_memberships bsm
          WHERE bsm.book_id = bm.book_id
        )
    `);

    // A merge can move books into a magazine or out of one, so the dates they sort by start over.
    await db.execute(sql`
      UPDATE book_series_memberships
      SET series_order_date = NULL
      WHERE book_id IN (${bookIdList}) AND series_order_date IS NOT NULL
    `);
    await syncIssueOrderDates(db, scopedBookIds);

    await db.execute(sql`
      UPDATE books
      SET updated_at = now()
      WHERE id IN (${bookIdList})
    `);
  }

  private async deleteUnusedSeriesRows(seriesIds: number[], db: Db): Promise<void> {
    const unusedSeriesIds = numericIds(seriesIds);
    if (unusedSeriesIds.length === 0) return;
    const seriesIdList = sqlNumberList(unusedSeriesIds);
    await db.execute(sql`
      DELETE FROM book_series s
      WHERE s.id IN (${seriesIdList})
        AND NOT EXISTS (
          SELECT 1 FROM book_series_memberships bsm
          WHERE bsm.series_id = s.id
        )
    `);
  }
}
