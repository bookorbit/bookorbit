import { bookTitleKey, keyOrderBy } from '../../common/utils/title-order-sql.utils';
import type { TitleOrderMode } from '@bookorbit/types';
import { Inject, Injectable } from '@nestjs/common';
import {
  SQL,
  and,
  asc,
  count,
  countDistinct,
  desc,
  eq,
  getTableColumns,
  gte,
  isNotNull,
  isNull,
  lte,
  inArray,
  max,
  notExists,
  or,
  sql,
} from 'drizzle-orm';
import { NodePgDatabase } from 'drizzle-orm/node-postgres';

import type { ContentFilterRules } from '@bookorbit/types';

import { DB } from '../../db';
import type { DbTx } from './annotation-sync.repository';
import { foldActivityRows, foldChapterRows } from './annotation-stats.utils';
import { accentInsensitiveIlike } from '../../common/utils/accent-insensitive-search.utils';
import { buildContentFilterClauses } from '../../common/utils/content-filter-sql.utils';
import * as schema from '../../db/schema';
import {
  annotationPositions,
  annotationSyncState,
  annotations,
  authors,
  bookAuthors,
  bookFiles,
  bookMetadata,
  books,
  AnnotationRow,
  NewAnnotation,
} from '../../db/schema';

type Db = NodePgDatabase<typeof schema>;

// Revoking a Kobo deletes its sync rows; this covers rows from devices revoked before it did, which
// can never acknowledge anything again.
const syncedByLiveDevice = or(
  sql`${annotationSyncState.source} <> 'kobo'`,
  sql`exists (select 1 from ${schema.koboDevices} where ${schema.koboDevices.userId} = ${annotationSyncState.userId} and ${schema.koboDevices.id}::text = ${annotationSyncState.deviceId})`,
)!;

export type AnnotationWithCfi = AnnotationRow & {
  cfi: string | null;
  /** The file the stored CFI belongs to; null for CFIs stored before positions recorded one. */
  cfiFileId?: number | null;
  cfiStatus: string | null;
  cfiExtras: Record<string, unknown> | null;
  jumpFileId: number | null;
  pageno: number | null;
  pdfPos0?: string | null;
  pdfStatus?: string | null;
  /** The zero-based page index of a note on a comic or DjVu page, as stored in its `page` position. */
  pagePos0?: string | null;
};
export type HubAnnotationRow = AnnotationWithCfi & {
  bookTitle: string | null;
  author: string | null;
  isbn: string | null;
  jumpFileFormat: string | null;
  xpointer: string | null;
};

function highlightedAt(): SQL<Date> {
  return sql<Date>`coalesce(${annotations.sourceCreatedAt}, ${annotations.createdAt})`;
}

/** Starring an already starred row keeps its original timestamp. */
function starredAtValue(starred: boolean): SQL<Date> | null {
  return starred ? sql<Date>`coalesce(${annotations.starredAt}, now())` : null;
}

/** The books the caller can still open: library access plus content rules, as book routes check them. */
export interface HubAccess {
  libraryIds: number[];
  contentFilters?: ContentFilterRules;
}

export interface HubFilters {
  titleOrder?: TitleOrderMode;
  access?: HubAccess;
  bookId?: number;
  colors?: string[];
  styles?: string[];
  origins?: string[];
  chapter?: string;
  search?: string;
  dateFrom?: Date;
  dateTo?: Date;
  hasNote?: boolean;
  /** Only highlights whose canonical position is not `exact`. */
  needsReview?: boolean;
  status: 'active' | 'trashed';
}

export interface HubSort {
  by: 'createdAt' | 'book' | 'color' | 'origin';
  dir: 'asc' | 'desc';
}

export interface AnnotationFilters {
  annotationId?: number;
  bookFileId?: number;
  colors?: string[];
  search?: string;
  chapter?: string;
  dateFrom?: Date;
  dateTo?: Date;
  hasNote?: boolean;
  /** Only annotations whose canonical position is not `exact`. */
  needsReview?: boolean;
}

export interface AnnotationSort {
  by: 'position' | 'createdAt';
  dir: 'asc' | 'desc';
}

export interface PaginatedAnnotations {
  items: AnnotationWithCfi[];
  total: number;
}

export interface AnnotationChapterStatResult {
  title: string | null;
  count: number;
  colors: { color: string; count: number }[];
  chapterIndex: number | null;
  order: number | null;
  firstCreatedAt: string;
}

export interface AnnotationActivityResult {
  day: string;
  count: number;
  origins: { origin: AnnotationRow['origin']; count: number }[];
}

export interface AnnotationStatsResult {
  totalHighlights: number;
  colorBreakdown: { color: string; count: number }[];
  originBreakdown: { origin: AnnotationRow['origin']; count: number }[];
  chaptersWithHighlights: number;
  highlightsWithNotes: number;
  highlightsNeedingReview: number;
  chapterBreakdown: AnnotationChapterStatResult[];
  activity: AnnotationActivityResult[];
}

@Injectable()
export class AnnotationRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  private hubColumns() {
    const jumpFileId = sql<number | null>`coalesce(
      ${annotationPositions.bookFileId},
      (select ap2.book_file_id from annotation_positions ap2 where ap2.annotation_id = ${annotations.id} and ap2.format in ('xpointer', 'pdf', 'page') limit 1),
      ${books.primaryFileId}
    )`;
    return {
      ...getTableColumns(annotations),
      cfi: annotationPositions.pos0,
      cfiStatus: annotationPositions.status,
      cfiExtras: annotationPositions.extras,
      bookTitle: bookMetadata.title,
      isbn: sql<string | null>`coalesce(${bookMetadata.isbn13}, ${bookMetadata.isbn10})`,
      author: sql<
        string | null
      >`(select string_agg(${authors.name}, ', ' order by ${bookAuthors.displayOrder}) from ${bookAuthors} inner join ${authors} on ${authors.id} = ${bookAuthors.authorId} where ${bookAuthors.bookId} = ${annotations.bookId})`,
      jumpFileId,
      jumpFileFormat: sql<string | null>`(select ${bookFiles.format} from ${bookFiles} where ${bookFiles.id} = ${jumpFileId} limit 1)`,
      pageno: sql<
        number | null
      >`(select (ap3.extras ->> 'pageno')::int from annotation_positions ap3 where ap3.annotation_id = ${annotations.id} and ap3.format in ('xpointer', 'pdf', 'page') limit 1)`,
      xpointer: sql<
        string | null
      >`(select ap4.pos0 from annotation_positions ap4 where ap4.annotation_id = ${annotations.id} and ap4.format = 'xpointer' limit 1)`,
      pagePos0: sql<
        string | null
      >`(select ap6.pos0 from annotation_positions ap6 where ap6.annotation_id = ${annotations.id} and ap6.format = 'page' limit 1)`,
    };
  }

  private selectWithCfi() {
    return this.db
      .select({
        ...getTableColumns(annotations),
        cfi: annotationPositions.pos0,
        cfiFileId: annotationPositions.bookFileId,
        cfiStatus: annotationPositions.status,
        cfiExtras: annotationPositions.extras,
        jumpFileId: sql<
          number | null
        >`coalesce(${annotationPositions.bookFileId}, (select ap2.book_file_id from annotation_positions ap2 where ap2.annotation_id = ${annotations.id} and ap2.format in ('xpointer', 'pdf', 'page') limit 1), ${books.primaryFileId})`,
        pageno: sql<
          number | null
        >`(select (ap3.extras ->> 'pageno')::int from annotation_positions ap3 where ap3.annotation_id = ${annotations.id} and ap3.format in ('xpointer', 'pdf', 'page') limit 1)`,
        pdfPos0: sql<
          string | null
        >`(select ap4.pos0 from annotation_positions ap4 where ap4.annotation_id = ${annotations.id} and ap4.format = 'pdf' limit 1)`,
        pdfStatus: sql<
          string | null
        >`(select ap5.status from annotation_positions ap5 where ap5.annotation_id = ${annotations.id} and ap5.format = 'pdf' limit 1)`,
        pagePos0: sql<
          string | null
        >`(select ap6.pos0 from annotation_positions ap6 where ap6.annotation_id = ${annotations.id} and ap6.format = 'page' limit 1)`,
      })
      .from(annotations)
      .leftJoin(annotationPositions, and(eq(annotationPositions.annotationId, annotations.id), eq(annotationPositions.format, 'cfi')))
      .leftJoin(books, eq(books.id, annotations.bookId));
  }

  async findByBookId(bookId: number, userId: number): Promise<AnnotationWithCfi[]> {
    return this.selectWithCfi()
      .where(and(...this.baseConditions(bookId, userId)))
      .orderBy(asc(highlightedAt()));
  }

  async findById(bookId: number, annotationId: number, userId: number): Promise<AnnotationWithCfi | null> {
    const [row] = await this.selectWithCfi()
      .where(and(eq(annotations.id, annotationId), ...this.baseConditions(bookId, userId)))
      .limit(1);
    return row ?? null;
  }

  async findPaginated(
    bookId: number,
    userId: number,
    filters: AnnotationFilters,
    sort: AnnotationSort,
    page: number,
    pageSize: number,
  ): Promise<PaginatedAnnotations> {
    const conditions = this.buildConditions(bookId, userId, filters);
    const orderBy = this.buildOrderBy(sort);
    const offset = (page - 1) * pageSize;

    const [items, totalResult] = await Promise.all([
      this.selectWithCfi()
        .where(and(...conditions))
        .orderBy(...orderBy)
        .limit(pageSize)
        .offset(offset),
      this.db
        .select({ count: count() })
        .from(annotations)
        .leftJoin(annotationPositions, and(eq(annotationPositions.annotationId, annotations.id), eq(annotationPositions.format, 'cfi')))
        .where(and(...conditions)),
    ]);

    return { items, total: totalResult[0]?.count ?? 0 };
  }

  async getStats(bookId: number, userId: number, filters: AnnotationFilters): Promise<AnnotationStatsResult> {
    const conditions = this.buildConditions(bookId, userId, filters);
    const cfiJoin = and(eq(annotationPositions.annotationId, annotations.id), eq(annotationPositions.format, 'cfi'));
    // The review chip's own total, so it does not collapse to the filtered count once on.
    const reviewConditions = this.buildConditions(bookId, userId, { ...filters, needsReview: undefined });

    const [aggregateResult, colorResult, originResult, chapterResult, activityResult, reviewResult] = await Promise.all([
      this.db
        .select({
          totalHighlights: count(),
          chaptersWithHighlights: countDistinct(annotations.chapterTitle),
          highlightsWithNotes: count(sql`case when ${annotations.note} is not null and ${annotations.note} != '' then 1 end`),
        })
        .from(annotations)
        .leftJoin(annotationPositions, cfiJoin)
        .where(and(...conditions)),
      this.db
        .select({
          color: annotations.color,
          count: count(),
        })
        .from(annotations)
        .leftJoin(annotationPositions, cfiJoin)
        .where(and(...conditions))
        .groupBy(annotations.color)
        .orderBy(desc(count())),
      this.db
        .select({
          origin: annotations.origin,
          count: count(),
        })
        .from(annotations)
        .leftJoin(annotationPositions, cfiJoin)
        .where(and(...conditions))
        .groupBy(annotations.origin)
        .orderBy(desc(count())),
      this.db
        .select({
          title: annotations.chapterTitle,
          color: annotations.color,
          count: count(),
          chapterIndex: sql<number | null>`min((${annotationPositions.extras} ->> 'chapterIndex')::int)`,
          // The step after `/6` in an epub CFI addresses the spine itemref. Kept raw here and
          // converted to a spine index in foldChapterRows, where it can be tested.
          cfiSpineStep: sql<number | null>`min(nullif(substring(${annotationPositions.pos0} from 'epubcfi[(]/6/([0-9]+)'), '')::int)`,
          firstCreatedAt: sql<Date>`min(${highlightedAt()})`,
        })
        .from(annotations)
        .leftJoin(annotationPositions, cfiJoin)
        .where(and(...conditions))
        .groupBy(annotations.chapterTitle, annotations.color),
      this.db
        .select({
          day: sql<string>`to_char(${highlightedAt()} at time zone 'UTC', 'YYYY-MM-DD')`,
          origin: annotations.origin,
          count: count(),
        })
        .from(annotations)
        .leftJoin(annotationPositions, cfiJoin)
        .where(and(...conditions))
        .groupBy(sql`1`, annotations.origin),
      this.db
        .select({ total: count() })
        .from(annotations)
        .innerJoin(annotationPositions, and(eq(annotationPositions.annotationId, annotations.id), eq(annotationPositions.format, 'cfi')))
        .where(and(...reviewConditions, sql`${annotationPositions.status} <> 'exact'`)),
    ]);

    const agg = aggregateResult[0];

    return {
      totalHighlights: agg?.totalHighlights ?? 0,
      chaptersWithHighlights: agg?.chaptersWithHighlights ?? 0,
      highlightsWithNotes: agg?.highlightsWithNotes ?? 0,
      highlightsNeedingReview: Number(reviewResult[0]?.total ?? 0),
      colorBreakdown: colorResult.map((r) => ({ color: r.color, count: r.count })),
      originBreakdown: originResult.map((r) => ({ origin: r.origin, count: r.count })),
      chapterBreakdown: foldChapterRows(chapterResult),
      activity: foldActivityRows(activityResult),
    };
  }

  async getDistinctChapters(bookId: number, userId: number): Promise<string[]> {
    const rows = await this.db
      .selectDistinct({ chapterTitle: annotations.chapterTitle })
      .from(annotations)
      .where(and(...this.baseConditions(bookId, userId), isNotNull(annotations.chapterTitle)))
      .orderBy(asc(annotations.chapterTitle));

    return rows.map((r) => r.chapterTitle).filter((t): t is string => t != null);
  }

  async create(data: NewAnnotation & { cfi: string; bookFileId?: number | null }): Promise<AnnotationWithCfi> {
    const { cfi, bookFileId, ...annotationData } = data;
    return this.db.transaction(async (tx) => {
      const [row] = await tx.insert(annotations).values(annotationData).returning();
      await tx.insert(annotationPositions).values({
        annotationId: row.id,
        userId: row.userId,
        bookFileId: bookFileId ?? null,
        format: 'cfi',
        pos0: cfi,
        status: 'exact',
      });
      return { ...row, cfi, cfiStatus: 'exact', cfiExtras: null, jumpFileId: bookFileId ?? null, pageno: null };
    });
  }

  /**
   * Creates an annotation and its `pdf` position in one transaction. The geometry JSON is
   * stored in pos0, the 1-based page in `extras.pageno` (so the hub can derive a page deep
   * link), and bookFileId anchors the jump target. Returns the row shaped like the read model.
   */
  async createPdf(data: NewAnnotation & { bookFileId?: number | null }, pdf: { page: number; pos0: string }): Promise<AnnotationWithCfi> {
    const { bookFileId, ...annotationData } = data;
    const pageno = pdf.page + 1;
    return this.db.transaction(async (tx) => {
      const [row] = await tx.insert(annotations).values(annotationData).returning();
      await tx.insert(annotationPositions).values({
        annotationId: row.id,
        userId: row.userId,
        bookFileId: bookFileId ?? null,
        format: 'pdf',
        pos0: pdf.pos0,
        status: 'exact',
        extras: { pageno },
      });
      return {
        ...row,
        cfi: null,
        cfiStatus: null,
        cfiExtras: null,
        jumpFileId: bookFileId ?? null,
        pageno,
        pdfPos0: pdf.pos0,
        pdfStatus: 'exact',
      };
    });
  }

  /**
   * Creates a note on a whole page of a comic or DjVu file and its `page` position in one
   * transaction. pos0 holds the zero-based page index and `extras.pageno` the 1-based page, the
   * same page field PDF positions carry, so jump links and page ordering treat both alike.
   */
  async createPage(data: NewAnnotation & { bookFileId: number }, page: number): Promise<AnnotationWithCfi> {
    const { bookFileId, ...annotationData } = data;
    const pageno = page + 1;
    const pos0 = String(page);
    return this.db.transaction(async (tx) => {
      const [row] = await tx.insert(annotations).values(annotationData).returning();
      await tx.insert(annotationPositions).values({
        annotationId: row.id,
        userId: row.userId,
        bookFileId,
        format: 'page',
        pos0,
        status: 'exact',
        extras: { pageno },
      });
      return { ...row, cfi: null, cfiStatus: null, cfiExtras: null, jumpFileId: bookFileId, pageno, pagePos0: pos0 };
    });
  }

  /**
   * `version` drives device push-down, so it moves for a content change and stays put for a
   * request that only stars or unstars. A request with no star field keeps the old behaviour of
   * always bumping, so nothing an older client sends changes meaning.
   */
  async update(
    bookId: number,
    annotationId: number,
    userId: number,
    data: Partial<Pick<NewAnnotation, 'note' | 'color' | 'style'>>,
    options: { starred?: boolean } = {},
  ): Promise<AnnotationWithCfi | null> {
    const contentChanged = data.note !== undefined || data.color !== undefined || data.style !== undefined;
    const bumpVersion = options.starred === undefined || contentChanged;
    const [row] = await this.db
      .update(annotations)
      .set({
        ...data,
        ...(bumpVersion && { version: sql`${annotations.version} + 1` }),
        ...(contentChanged && { contentUpdatedAt: sql`now()` }),
        ...(options.starred !== undefined && { starredAt: starredAtValue(options.starred) }),
        updatedAt: sql`now()`,
      })
      .where(and(eq(annotations.id, annotationId), ...this.baseConditions(bookId, userId)))
      .returning();
    if (!row) return null;
    return this.findById(bookId, annotationId, userId);
  }

  async softDelete(bookId: number, annotationId: number, userId: number): Promise<boolean> {
    const result = await this.db
      .update(annotations)
      .set({ deletedAt: sql`now()`, version: sql`${annotations.version} + 1`, updatedAt: sql`now()` })
      .where(and(eq(annotations.id, annotationId), ...this.baseConditions(bookId, userId)))
      .returning({ id: annotations.id });
    return result.length > 0;
  }

  async restore(annotationId: number, userId: number): Promise<AnnotationRow | null> {
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .update(annotations)
        .set({ deletedAt: null, version: sql`${annotations.version} + 1`, updatedAt: sql`now()` })
        .where(and(eq(annotations.id, annotationId), eq(annotations.userId, userId), isNotNull(annotations.deletedAt)))
        .returning();
      if (!row) return null;
      await this.forgetKoreaderStates([annotationId], userId, tx);
      return row;
    });
  }

  /** Restores trashed rows exactly like {@link restore}, one transaction for the batch. */
  async bulkRestore(userId: number, ids: number[], access?: HubAccess, within?: DbTx): Promise<number> {
    if (ids.length === 0) return 0;
    const restoreAll = async (tx: DbTx) => {
      const restored = await tx
        .update(annotations)
        .set({ deletedAt: null, version: sql`${annotations.version} + 1`, updatedAt: sql`now()` })
        .where(and(inArray(annotations.id, ids), eq(annotations.userId, userId), isNotNull(annotations.deletedAt), ...this.hubAccessSql(access)))
        .returning({ id: annotations.id });
      await this.forgetKoreaderStates(
        restored.map((row) => row.id),
        userId,
        tx,
      );
      return restored.length;
    };
    return within ? restoreAll(within) : this.db.transaction(restoreAll);
  }

  // A device may have removed the highlight even when its delete ack was lost. Re-deliver the
  // restored identity before accepting another absence as a deletion.
  private async forgetKoreaderStates(annotationIds: number[], userId: number, tx: DbTx): Promise<void> {
    if (annotationIds.length === 0) return;
    await tx
      .delete(annotationSyncState)
      .where(
        and(
          inArray(annotationSyncState.annotationId, annotationIds),
          eq(annotationSyncState.userId, userId),
          eq(annotationSyncState.source, 'koreader'),
        ),
      );
  }

  /**
   * Hard delete, allowed only once every device that ever synced the annotation has
   * acknowledged its deletion (otherwise an unaware device would re-upload it as new).
   */
  async purge(annotationId: number, userId: number): Promise<'purged' | 'pending_device_sync' | 'not_found'> {
    const result = await this.db
      .delete(annotations)
      .where(
        and(
          eq(annotations.id, annotationId),
          eq(annotations.userId, userId),
          isNotNull(annotations.deletedAt),
          notExists(
            this.db
              .select({ one: sql`1` })
              .from(annotationSyncState)
              .where(and(eq(annotationSyncState.annotationId, annotations.id), isNull(annotationSyncState.deleteAckedAt), syncedByLiveDevice)),
          ),
        ),
      )
      .returning({ id: annotations.id });
    if (result.length > 0) return 'purged';

    const [existing] = await this.db
      .select({ id: annotations.id })
      .from(annotations)
      .where(and(eq(annotations.id, annotationId), eq(annotations.userId, userId), isNotNull(annotations.deletedAt)))
      .limit(1);
    return existing ? 'pending_device_sync' : 'not_found';
  }

  async findHubPaginated(userId: number, filters: HubFilters, sort: HubSort, page: number, pageSize: number) {
    const conditions = this.buildHubConditions(userId, filters);
    const direction = sort.dir === 'desc' ? desc : asc;
    // The hub groups a page at a time, so a grouped run only ever lands whole when the
    // rows arrive already ordered by the grouping key. Every non-date sort therefore
    // falls back to newest-first inside the group.
    const withinGroup = [desc(highlightedAt()), desc(annotations.id)];
    const orderBy =
      sort.by === 'book'
        ? [direction(bookMetadata.title), ...withinGroup]
        : sort.by === 'color'
          ? [direction(annotations.color), ...withinGroup]
          : sort.by === 'origin'
            ? [direction(annotations.origin), ...withinGroup]
            : [direction(highlightedAt()), direction(annotations.id)];
    const offset = (page - 1) * pageSize;

    const [items, totalResult] = await Promise.all([
      this.db
        .select(this.hubColumns())
        .from(annotations)
        .leftJoin(annotationPositions, and(eq(annotationPositions.annotationId, annotations.id), eq(annotationPositions.format, 'cfi')))
        .leftJoin(bookMetadata, eq(bookMetadata.bookId, annotations.bookId))
        .leftJoin(books, eq(books.id, annotations.bookId))
        .where(and(...conditions))
        .orderBy(...orderBy)
        .limit(pageSize)
        .offset(offset),
      this.db
        .select({ count: count() })
        .from(annotations)
        .leftJoin(bookMetadata, eq(bookMetadata.bookId, annotations.bookId))
        .leftJoin(books, eq(books.id, annotations.bookId))
        .where(and(...conditions)),
    ]);

    return { items: items as HubAnnotationRow[], total: totalResult[0]?.count ?? 0 };
  }

  async countHub(userId: number, filters: HubFilters): Promise<number> {
    const [row] = await this.db
      .select({ total: count() })
      .from(annotations)
      .where(and(...this.buildHubConditions(userId, filters)));
    return Number(row?.total ?? 0);
  }

  async findHubById(userId: number, annotationId: number, access?: HubAccess): Promise<HubAnnotationRow | null> {
    const [row] = await this.db
      .select(this.hubColumns())
      .from(annotations)
      .leftJoin(annotationPositions, and(eq(annotationPositions.annotationId, annotations.id), eq(annotationPositions.format, 'cfi')))
      .leftJoin(bookMetadata, eq(bookMetadata.bookId, annotations.bookId))
      .leftJoin(books, eq(books.id, annotations.bookId))
      .where(and(eq(annotations.id, annotationId), eq(annotations.userId, userId), ...this.hubAccessSql(access)))
      .limit(1);
    return (row as HubAnnotationRow | undefined) ?? null;
  }

  async findHubAll(userId: number, filters: HubFilters, limit = 5000): Promise<HubAnnotationRow[]> {
    const conditions = this.buildHubConditions(userId, filters);
    const rows = await this.db
      .select(this.hubColumns())
      .from(annotations)
      .leftJoin(annotationPositions, and(eq(annotationPositions.annotationId, annotations.id), eq(annotationPositions.format, 'cfi')))
      .leftJoin(bookMetadata, eq(bookMetadata.bookId, annotations.bookId))
      .leftJoin(books, eq(books.id, annotations.bookId))
      .where(and(...conditions))
      // Book by book, then each book in reading order, so chapters come out as they are read
      // rather than alphabetically. The book id keeps two books sharing a title apart.
      .orderBy(
        keyOrderBy(bookTitleKey(filters.titleOrder), 'ASC'),
        asc(annotations.bookId),
        ...readingPositionOrder('asc'),
        asc(highlightedAt()),
        asc(annotations.id),
      )
      .limit(limit);
    return rows as HubAnnotationRow[];
  }

  async getHubStats(userId: number, filters: HubFilters) {
    const conditions = this.buildHubConditions(userId, filters);
    const [row] = await this.db
      .select({
        books: countDistinct(annotations.bookId),
        withNotes: sql<number>`count(*) filter (where ${annotations.note} is not null and ${annotations.note} <> '')`,
        web: sql<number>`count(*) filter (where ${annotations.origin} = 'web')`,
        koreader: sql<number>`count(*) filter (where ${annotations.origin} = 'koreader')`,
        kobo: sql<number>`count(*) filter (where ${annotations.origin} = 'kobo')`,
        import: sql<number>`count(*) filter (where ${annotations.origin} = 'import')`,
      })
      .from(annotations)
      .where(and(...conditions));
    return row;
  }

  /** Library-wide colour composition, ordered heaviest first for the hub's colour band. */
  async getHubColorBreakdown(userId: number, filters: HubFilters) {
    return this.db
      .select({ color: annotations.color, count: count() })
      .from(annotations)
      .where(and(...this.buildHubConditions(userId, filters)))
      .groupBy(annotations.color)
      .orderBy(desc(count()), asc(annotations.color));
  }

  /**
   * Highlights whose canonical position is not `exact`. A row with no cfi position at all
   * is not counted: nothing was ever resolved for it, so there is nothing to review.
   */
  async countHubNeedsReview(userId: number, filters: HubFilters): Promise<number> {
    // Deliberately drops `needsReview`: this is the count the chip shows, and it has to
    // keep reading 132 while the filter it toggles is on.
    const rest: HubFilters = { ...filters, needsReview: undefined };
    const [row] = await this.db
      .select({ total: count() })
      .from(annotations)
      .innerJoin(annotationPositions, and(eq(annotationPositions.annotationId, annotations.id), eq(annotationPositions.format, 'cfi')))
      .where(and(...this.buildHubConditions(userId, rest), sql`${annotationPositions.status} <> 'exact'`));
    return Number(row?.total ?? 0);
  }

  /** The whole trash, deliberately ignoring the caller's status filter. */
  async countHubTrashed(userId: number, access?: HubAccess): Promise<number> {
    const [row] = await this.db
      .select({ total: count() })
      .from(annotations)
      .where(and(eq(annotations.userId, userId), isNotNull(annotations.deletedAt), ...this.hubAccessSql(access)));
    return Number(row?.total ?? 0);
  }

  /**
   * Weekly marking activity, bucketed on Monday in UTC to match the day buckets the book
   * tab already uses. Grouping by `(week, origin)` in one pass gives the totals and the
   * stacked composition together.
   */
  async getHubActivityWeeks(userId: number, filters: HubFilters, since: Date) {
    return this.db
      .select({
        weekStart: sql<string>`to_char(date_trunc('week', ${highlightedAt()} at time zone 'UTC'), 'YYYY-MM-DD')`,
        origin: annotations.origin,
        count: count(),
      })
      .from(annotations)
      .where(and(...this.buildHubConditions(userId, filters), gte(highlightedAt(), since)))
      .groupBy(sql`1`, annotations.origin)
      .orderBy(sql`1`);
  }

  /**
   * Every device that has ever exchanged annotations, collapsed to one row each. `behind`
   * counts rows the device has not acknowledged at the canonical version, which is what
   * makes "did my Kobo's highlights arrive" a question this page can answer at all.
   */
  async getHubDeviceSummary(userId: number, access?: HubAccess) {
    return this.db
      .select({
        source: annotationSyncState.source,
        deviceId: annotationSyncState.deviceId,
        annotations: count(),
        behind: sql<number>`count(*) filter (where ${annotationSyncState.lastAppliedVersion} < ${annotations.version} and ${annotations.deletedAt} is null)`,
        lastSyncedAt: max(annotationSyncState.lastSyncedAt),
      })
      .from(annotationSyncState)
      .innerJoin(annotations, eq(annotations.id, annotationSyncState.annotationId))
      .where(and(eq(annotationSyncState.userId, userId), syncedByLiveDevice, ...this.hubAccessSql(access)))
      .groupBy(annotationSyncState.source, annotationSyncState.deviceId)
      .orderBy(desc(max(annotationSyncState.lastSyncedAt)));
  }

  private bookFacetAuthorSql() {
    return sql<
      string | null
    >`(select string_agg(${authors.name}, ', ' order by ${bookAuthors.displayOrder}) from ${bookAuthors} inner join ${authors} on ${authors.id} = ${bookAuthors.authorId} where ${bookAuthors.bookId} = ${annotations.bookId})`;
  }

  /**
   * `recent` is what the filter combobox wants: the books you just marked, first.
   * `count` is what the hub's shelf wants: the books you have marked most.
   */
  async findHubBookFacets(
    userId: number,
    params: { status: 'active' | 'trashed'; q?: string; limit: number; order?: 'recent' | 'count'; access?: HubAccess; titleOrder?: TitleOrderMode },
  ) {
    const conditions: SQL[] = [
      eq(annotations.userId, userId),
      params.status === 'trashed' ? isNotNull(annotations.deletedAt) : isNull(annotations.deletedAt),
      ...this.hubAccessSql(params.access),
    ];
    const term = params.q?.trim();
    if (term) {
      const pattern = `%${term}%`;
      conditions.push(
        or(
          accentInsensitiveIlike(bookMetadata.title, pattern),
          sql`exists (select 1 from ${bookAuthors} inner join ${authors} on ${authors.id} = ${bookAuthors.authorId} where ${bookAuthors.bookId} = ${annotations.bookId} and ${accentInsensitiveIlike(authors.name, pattern)})`,
        )!,
      );
    }
    const titleKey = bookTitleKey(params.titleOrder);
    return this.db
      .select({
        bookId: annotations.bookId,
        bookTitle: bookMetadata.title,
        author: this.bookFacetAuthorSql(),
        count: count(),
      })
      .from(annotations)
      .leftJoin(bookMetadata, eq(bookMetadata.bookId, annotations.bookId))
      .where(and(...conditions))
      .groupBy(annotations.bookId, bookMetadata.title, titleKey)
      .orderBy(params.order === 'count' ? desc(count()) : desc(max(highlightedAt())), keyOrderBy(titleKey, 'ASC'), asc(annotations.bookId))
      .limit(params.limit);
  }

  async findHubBookFacet(userId: number, status: 'active' | 'trashed', bookId: number, access?: HubAccess) {
    const rows = await this.db
      .select({
        bookId: annotations.bookId,
        bookTitle: bookMetadata.title,
        author: this.bookFacetAuthorSql(),
        count: count(),
      })
      .from(annotations)
      .leftJoin(bookMetadata, eq(bookMetadata.bookId, annotations.bookId))
      .where(
        and(
          eq(annotations.userId, userId),
          eq(annotations.bookId, bookId),
          status === 'trashed' ? isNotNull(annotations.deletedAt) : isNull(annotations.deletedAt),
          ...this.hubAccessSql(access),
        ),
      )
      .groupBy(annotations.bookId, bookMetadata.title)
      .limit(1);
    return rows[0] ?? null;
  }

  /** Restoring goes through {@link bulkRestore}, which also resets device sync state. */
  async bulkTrash(userId: number, ids: number[], access?: HubAccess): Promise<number> {
    if (ids.length === 0) return 0;
    const result = await this.db
      .update(annotations)
      .set({ deletedAt: sql`now()`, version: sql`${annotations.version} + 1`, updatedAt: sql`now()` })
      .where(and(inArray(annotations.id, ids), eq(annotations.userId, userId), isNull(annotations.deletedAt), ...this.hubAccessSql(access)))
      .returning({ id: annotations.id });
    return result.length;
  }

  /** Active rows only, and only those whose star actually changes; never bumps the version. */
  async bulkSetStarred(userId: number, ids: number[], starred: boolean, access?: HubAccess): Promise<number> {
    if (ids.length === 0) return 0;
    const result = await this.db
      .update(annotations)
      .set({ starredAt: starredAtValue(starred), updatedAt: sql`now()` })
      .where(
        and(
          inArray(annotations.id, ids),
          eq(annotations.userId, userId),
          isNull(annotations.deletedAt),
          starred ? isNull(annotations.starredAt) : isNotNull(annotations.starredAt),
          ...this.hubAccessSql(access),
        ),
      )
      .returning({ id: annotations.id });
    return result.length;
  }

  async bulkRestyle(userId: number, ids: number[], patch: { color?: string; style?: string }, access?: HubAccess): Promise<number> {
    if (ids.length === 0 || (patch.color === undefined && patch.style === undefined)) return 0;
    const result = await this.db
      .update(annotations)
      .set({ ...patch, version: sql`${annotations.version} + 1`, contentUpdatedAt: sql`now()`, updatedAt: sql`now()` })
      .where(and(inArray(annotations.id, ids), eq(annotations.userId, userId), isNull(annotations.deletedAt), ...this.hubAccessSql(access)))
      .returning({ id: annotations.id });
    return result.length;
  }

  // An EXISTS on the book, not a join, for the same reason as buildHubConditions' needsReview.
  private hubAccessSql(access: HubAccess | undefined): SQL[] {
    if (!access) return [];
    if (access.libraryIds.length === 0) return [sql`false`];
    const bookRules = [
      inArray(books.libraryId, access.libraryIds),
      ...(access.contentFilters ? buildContentFilterClauses(access.contentFilters, this.db) : []),
    ];
    return [sql`exists (select 1 from ${books} where ${books.id} = ${annotations.bookId} and ${and(...bookRules)})`];
  }

  private buildHubConditions(userId: number, filters: HubFilters): SQL[] {
    const conditions: SQL[] = [eq(annotations.userId, userId), ...this.hubAccessSql(filters.access)];
    conditions.push(filters.status === 'trashed' ? isNotNull(annotations.deletedAt) : isNull(annotations.deletedAt));
    if (filters.bookId !== undefined) conditions.push(eq(annotations.bookId, filters.bookId));
    if (filters.colors && filters.colors.length > 0) conditions.push(inArray(annotations.color, filters.colors));
    if (filters.styles && filters.styles.length > 0) conditions.push(inArray(annotations.style, filters.styles));
    if (filters.origins && filters.origins.length > 0) conditions.push(inArray(annotations.origin, filters.origins as AnnotationRow['origin'][]));
    if (filters.chapter) conditions.push(eq(annotations.chapterTitle, filters.chapter));
    if (filters.search) {
      const pattern = `%${filters.search}%`;
      conditions.push(or(accentInsensitiveIlike(annotations.text, pattern), accentInsensitiveIlike(annotations.note, pattern))!);
    }
    if (filters.hasNote) conditions.push(sql`${annotations.note} is not null and ${annotations.note} <> ''`);
    // An EXISTS rather than a join: buildHubConditions is shared with the aggregates,
    // and a join there would multiply the counts it is asked for.
    if (filters.needsReview) {
      conditions.push(
        sql`exists (select 1 from ${annotationPositions} where ${annotationPositions.annotationId} = ${annotations.id} and ${annotationPositions.format} = 'cfi' and ${annotationPositions.status} <> 'exact')`,
      );
    }
    if (filters.dateFrom) conditions.push(gte(highlightedAt(), filters.dateFrom));
    if (filters.dateTo) conditions.push(lte(highlightedAt(), filters.dateTo));
    return conditions;
  }

  async findTrashed(userId: number, bookId?: number): Promise<AnnotationWithCfi[]> {
    const conditions = [eq(annotations.userId, userId), isNotNull(annotations.deletedAt)];
    if (bookId !== undefined) conditions.push(eq(annotations.bookId, bookId));
    return this.selectWithCfi()
      .where(and(...conditions))
      .orderBy(desc(annotations.deletedAt));
  }

  private baseConditions(bookId: number, userId: number): SQL[] {
    return [eq(annotations.bookId, bookId), eq(annotations.userId, userId), isNull(annotations.deletedAt)];
  }

  private buildConditions(bookId: number, userId: number, filters: AnnotationFilters): SQL[] {
    const conditions = this.baseConditions(bookId, userId);

    if (filters.annotationId !== undefined) {
      conditions.push(eq(annotations.id, filters.annotationId));
    }
    if (filters.bookFileId !== undefined) {
      conditions.push(
        sql`exists (select 1 from ${annotationPositions} ap_file where ap_file.annotation_id = ${annotations.id} and ap_file.book_file_id = ${filters.bookFileId})`,
      );
    }

    if (filters.colors && filters.colors.length > 0) {
      conditions.push(inArray(annotations.color, filters.colors));
    }
    if (filters.search) {
      const pattern = `%${filters.search}%`;
      conditions.push(or(accentInsensitiveIlike(annotations.text, pattern), accentInsensitiveIlike(annotations.note, pattern))!);
    }
    if (filters.chapter) {
      conditions.push(eq(annotations.chapterTitle, filters.chapter));
    }
    if (filters.dateFrom) {
      conditions.push(gte(highlightedAt(), filters.dateFrom));
    }
    if (filters.dateTo) {
      conditions.push(lte(highlightedAt(), filters.dateTo));
    }
    if (filters.hasNote) {
      conditions.push(sql`${annotations.note} is not null and ${annotations.note} <> ''`);
    }
    // EXISTS rather than a join: these conditions also feed getStats, where a join would
    // multiply every aggregate it is asked for.
    if (filters.needsReview) {
      conditions.push(
        sql`exists (select 1 from ${annotationPositions} where ${annotationPositions.annotationId} = ${annotations.id} and ${annotationPositions.format} = 'cfi' and ${annotationPositions.status} <> 'exact')`,
      );
    }

    return conditions;
  }

  private buildOrderBy(sort: AnnotationSort) {
    const direction = sort.dir === 'desc' ? desc : asc;
    if (sort.by === 'position') {
      return [...readingPositionOrder(sort.dir), direction(annotations.id)];
    }
    return [direction(highlightedAt()), direction(annotations.id)];
  }
}

/**
 * The numeric steps of a CFI as an array, which Postgres compares element by element, so `/6/8`
 * sorts before `/6/10` where the raw string would put it after. Null when the position is missing
 * or carries no steps, so those rows still fall to the end under `nulls last`. The ordinality
 * keeps the steps in the order they appear in the CFI, and `numeric` rather than `bigint` means a
 * malformed CFI with an absurdly long digit run cannot overflow and fail the whole listing.
 *
 * Character classes rather than backslash escapes: inside a template literal JavaScript eats `\d`.
 */
export function cfiStepsSortKey(pos0: SQL | typeof annotationPositions.pos0): SQL {
  return sql`nullif(array(
    select (step.m)[1]::numeric
    from regexp_matches(${pos0}, '[/:]([0-9]+)', 'g') with ordinality as step(m, n)
    order by step.n
  ), '{}'::numeric[])`;
}

/**
 * Where a highlight sits in the book: PDF or comic page, then the vertical offset on a PDF page,
 * then the CFI steps. Requires the canonical `cfi` position joined as `annotation_positions`.
 */
export function readingPositionOrder(dir: 'asc' | 'desc'): SQL[] {
  const sqlDirection = sql.raw(dir === 'desc' ? 'desc' : 'asc');
  const pdfPage = sql`(
    select case
      when ap_pdf.extras ->> 'pageno' ~ '^[0-9]+$' then (ap_pdf.extras ->> 'pageno')::int
      else null
    end
    from ${annotationPositions} ap_pdf
    where ap_pdf.annotation_id = ${annotations.id} and ap_pdf.format in ('pdf', 'page')
    limit 1
  )`;
  const pdfY = sql`(
    select ((regexp_match(ap_pdf.pos0, '"y"[[:space:]]*:[[:space:]]*(-?[0-9]+(?:[.][0-9]+)?)'))[1])::numeric
    from ${annotationPositions} ap_pdf
    where ap_pdf.annotation_id = ${annotations.id} and ap_pdf.format = 'pdf'
    limit 1
  )`;
  return [
    sql`${pdfPage} ${sqlDirection} nulls last`,
    sql`${pdfY} ${sqlDirection} nulls last`,
    sql`${cfiStepsSortKey(annotationPositions.pos0)} ${sqlDirection} nulls last`,
  ];
}
