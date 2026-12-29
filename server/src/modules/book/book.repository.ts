import { patternSeriesMemberships } from '../../db/book-pattern-series';
import {
  recordBookFileHashHistory,
  deleteBookFilesWithHashInvalidation,
  deleteBooksWithHashInvalidation,
  findRewrittenFileHashes,
} from '../../db/book-file-hash-history';
import { BadRequestException, Inject, Injectable, Optional } from '@nestjs/common';
import { SQL, and, asc, count, desc, eq, gt, inArray, isNotNull, isNull, lt, lte, ne, or, sql } from 'drizzle-orm';
import { SUPPORTED_BOOK_FORMATS } from '../upload/upload-validator.service';
import { NodePgDatabase } from 'drizzle-orm/node-postgres';

import type {
  CawpileRating,
  ContentFilterRules,
  CustomMetadataFieldTypeMap,
  JumpBucketKind,
  JumpBucketsResponse,
  SortField,
  SortSpec,
  TemporalJumpBucketPrecision,
  TemporalJumpBucketUnit,
  TitleOrderMode,
} from '@bookorbit/types';
import type { BookCardLinkInfo, UnscopedBookRecommendation } from '@bookorbit/types';
import {
  CAWPILE_SORT_FIELDS,
  PLAIN_EPUB_FILTER_FORMAT,
  READ_ALONG_FORMAT_PRIORITY,
  STORY_GUIDE_FEATURE,
  getBookMediaKind,
  isAudioFormat,
  isComicFormat,
  normalizeCoverAspectRatio,
} from '@bookorbit/types';
import { buildContentFilterClauses } from '../../common/utils/content-filter-sql.utils';
import { chunk } from '../../common/utils/batch.utils';
import { ratingColumns } from '../../common/utils/rating.utils';
import { cawpileColumns, cawpileFromColumns, cawpileSelection, cawpileSetSql, type CawpileInput } from '../../common/utils/cawpile.utils';
import { rankFileRowsByBook } from '../../common/utils/primary-file-selection.utils';
import type { PatternSeriesMembership } from '../../common/utils/pattern-tokens.utils';
import { accentInsensitiveIlike } from '../../common/utils/accent-insensitive-search.utils';
import { advanceIsoTimestamp } from '../../common/utils/iso-timestamp.utils';
import { parsePgTimestamptz } from '../../common/utils/pg-timestamp.utils';
import { scanStateInvalidationPaths } from '../../common/utils/scan-state-paths.utils';
import { magazineIssue, magazineIssueColumns, touchesPublishedDate, withIssueDetails } from '../../common/utils/published-date-precision.utils';
import type { CardSeriesMembershipRow } from './utils/assemble-book-cards';
import { seriesLatestOrderBySql, seriesLeadOrderBySql } from '../../common/utils/series-index-sql.utils';
import { hasReachedProgressThreshold } from '../../common/utils/progress-threshold.utils';
import { SeriesIdentityService } from '../../common/services/series-identity.service';
import { SeriesMembershipService } from '../../common/services/series-membership.service';
import { BookQueryBuilder } from './book-query-builder.service';
import { cawpileSortColumn } from './book-sort-builder.service';
import { letterJumpBucketExpr } from './jump-bucket-expr';
import { KEY_COLLATION, bookSeriesText, bookTitleKey, bookTitleText, titleOrderColumns } from '../../common/utils/title-order-sql.utils';
import { captureSortInputs, refreshSortTitlesForBooks, setSortTitleOverride, touchesSortInputs } from '../../db/book-sort-title';
import { LINK_FOLDED_BY_PREFERENCE_SQL, LINK_FOLDED_BY_SORT_SQL, LINK_FOLDED_COUNT_SQL, linkMembersCte } from '../../db/link-collapse-sql';
import { preserveOutgoingChapters } from '../../db/preserve-audiobook-revision';
import { DB } from '../../db';
import { runCancellable } from '../../db/cancellable-query';
import { bookLastReadAtSql, bookLastReadJoinSql, bookLastReadOnSql, bookLastReadRowsSql } from '../../db/book-last-read';
import { workCountSql } from '../../db/book-work-key';
import { postgresTimeZone } from '../../db/postgres-timezone';
import * as schema from '../../db/schema';
import {
  aiArtifacts,
  authors,
  bookAuthors,
  bookFileAudioTimelines,
  bookCommunityRatings,
  bookFiles,
  bookFileTexts,
  bookGenres,
  bookLinks,
  bookMetadata,
  bookNarrators,
  bookSeries,
  bookSeriesMemberships,
  books,
  bookTags,
  collectionBooks,
  collections,
  genres,
  koboDevices,
  koboLibrarySnapshots,
  koboReadingStates,
  koboSnapshotBooks,
  koboSyncSettings,
  koreaderDeviceProgress,
  koreaderProgressResets,
  libraries,
  libraryFolders,
  narrators,
  audiobookProgress,
  koreaderBookHashLinks,
  readingProgress,
  userBookReadAloudSyncSettings,
  userBookRatings,
  tags,
  userBookStatus,
} from '../../db/schema';
import type { BookFileAudioTimelineRow, NewBookFileAudioTimelineRow } from '../../db/schema';

type Db = NodePgDatabase<typeof schema>;
type DbTransaction = Parameters<Parameters<Db['transaction']>[0]>[0];
type MetadataUpdateExecutor = Pick<Db, 'delete' | 'execute' | 'insert' | 'select' | 'update'>;
type MetadataReadExecutor = Pick<Db, 'select'>;
type JsonObj = Record<string, unknown>;
type BookRepositoryTx = Parameters<Parameters<NodePgDatabase<typeof schema>['transaction']>[0]>[0];

type CollapsedRawRow = {
  id: number | null;
  library_id: number;
  status: string;
  cover_aspect_ratio: string;
  primary_file_id: number | null;
  folder_path: string;
  added_at: string;
  updated_at: string;
  title: string | null;
  series_id: number | null;
  series_name: string | null;
  series_index: string | null;
  published_date: string | null;
  published_year: number | null;
  language: string | null;
  rating: number | null;
  rating_exact: number | null;
  metadata_score: number | null;
  cover_source: string | null;
  locked_fields: string[] | null;
  subtitle: string | null;
  isbn13: string | null;
  hardcover_id: string | null;
  hardcover_edition_id: string | null;
  publisher: string | null;
  edition_name: string | null;
  page_count: number | null;
  sort_title: string | null;
  sort_series: string | null;
  sort_added_at: string | null;
  book_count: string | null;
  read_count: string | null;
  cover_book_ids: number[] | null;
  cover_updated_at_by_book_id: JsonObj | null;
  first_volume_book_id: number | null;
  latest_volume_book_id: number | null;
  first_unread_book_id: number | null;
  first_issue_year: number | null;
  last_issue_year: number | null;
  total_count: string;
  work_total: string;
  book_total: string;
};
type PatternMetadataRow = {
  bookId: number;
  libraryName: string;
  title: string | null;
  subtitle: string | null;
  publisher: string | null;
  publishedDate: string | null;
  publishedYear: number | null;
  originalPublishedYear: number | null;
  seriesMemberships: PatternSeriesMembership[] | null;
  language: string | null;
  seriesId: number | null;
  seriesName: string | null;
  seriesIndex: string | null;
  isbn13: string | null;
  authors: string[];
  narrators: string[];
};

function parseDateByBookId(value: JsonObj | null | undefined): Record<number, Date | null> {
  const result: Record<number, Date | null> = {};
  for (const [rawBookId, rawValue] of Object.entries(value ?? {})) {
    const bookId = Number(rawBookId);
    if (!Number.isInteger(bookId) || bookId <= 0) continue;
    if (rawValue instanceof Date) {
      result[bookId] = Number.isNaN(rawValue.getTime()) ? null : rawValue;
      continue;
    }
    if (typeof rawValue === 'string' || typeof rawValue === 'number') {
      const parsed = new Date(rawValue);
      result[bookId] = Number.isNaN(parsed.getTime()) ? null : parsed;
      continue;
    }
    result[bookId] = null;
  }
  return result;
}

const PROGRESS_EPSILON = 0.0001;

// Shared between the collapsed listing query and the collapsed jump-buckets
// queries: all must pick the exact same series representative, the first book in
// series lead order, or bucket indexes drift from listing offsets. Guarded by the
// jump-buckets invariant e2e test. A book outside a series represents itself, so
// only series books are sorted to find the lead: sorting every row of a large
// library to pick among a handful of series dominated the collapsed queries.
const IS_PERIODICAL_SQL = sql.raw(`coalesce(lead_series.kind = 'periodical', false)`);
const LEAD_SERIES_JOIN_SQL = sql.raw('LEFT JOIN book_series lead_series ON lead_series.id = book_metadata.series_id');
const SERIES_LEAD_CTE_SQL = sql.raw(`series_lead AS (
        SELECT DISTINCT ON (base.library_id, base.series_id) base.id
        FROM base_rows base
        WHERE base.series_id IS NOT NULL
        ORDER BY base.library_id, base.series_id, ${seriesLeadOrderBySql('base')}
      ),`);
const COLLAPSE_REPRESENTATIVE_WHERE_SQL = sql.raw('base.series_id IS NULL OR base.id IN (SELECT series_lead.id FROM series_lead)');
// The reader's CAWPILE sort columns, which buildCollapseOrderBy reads off both representatives CTEs.
const COLLAPSE_CAWPILE_COLUMNS_SQL = CAWPILE_SORT_FIELDS.map((field) => `ubr.${cawpileSortColumn(field)}`).join(', ');

type JumpBucketRawRow = {
  bucket: string;
  item_index: number | string;
  total: number | string;
};

type TemporalJumpBucketRawRow = JumpBucketRawRow & {
  is_unknown: boolean;
  unit: TemporalJumpBucketUnit;
  step: number | string;
};

type DiscreteJumpBucketRawRow = JumpBucketRawRow & {
  is_unknown: boolean;
};

type FlatDiscreteSourceParts = {
  prefixCte: SQL;
  join: SQL;
  value: SQL;
};

type CollapsedDiscreteSourceParts = {
  prefixCte: SQL;
  baseJoin: SQL;
  baseExtraSelect: SQL;
  representativeExtraSelect: SQL;
  value: SQL;
};

type TemporalSourceParts = {
  prefixCte: SQL;
  join: SQL;
  value: SQL;
  baseExtraSelect: SQL;
  representativeExtraSelect: SQL;
};

/**
 * The columns both collapsed queries add to their base rows so a representative carries what the
 * reader's title order files it under: the book's own comparison key and text, and those of its lead
 * series. A series stack takes its series' place, a standalone book its own.
 */
function collapsedOrderBaseSelectSql(mode: TitleOrderMode | undefined): SQL {
  const cols = titleOrderColumns(mode);
  return sql.raw(`book_metadata.${cols.titleKey} AS title_order_key,
          lead_series.${cols.seriesKey} AS series_order_key,
          ${cols.titleText} AS title_order_text,
          ${cols.seriesText('lead_series')} AS series_order_text`);
}

const COLLAPSED_ORDER_REPRESENTATIVE_SQL = sql.raw(`COALESCE(base.series_order_key, base.title_order_key) AS sort_title,
          base.series_order_key AS sort_series,
          COALESCE(base.series_order_text, base.title_order_text) AS sort_title_text,
          base.series_order_text AS sort_series_text`);

function flatDiscreteSourceParts(field: SortField, userId: number, mode?: TitleOrderMode): FlatDiscreteSourceParts | null {
  const empty = sql.raw('');
  const direct = (value: SQL): FlatDiscreteSourceParts => ({ prefixCte: empty, join: empty, value });

  switch (field) {
    case 'title':
      return direct(bookTitleText(mode));
    case 'author':
      return direct(sql`${books.primaryAuthorSortName}`);
    case 'series':
      return direct(bookSeriesText(mode));
    case 'publisher':
      return direct(sql`${bookMetadata.publisher}`);
    case 'language':
      return direct(sql`${bookMetadata.language}`);
    case 'format':
      return {
        prefixCte: empty,
        join: sql`LEFT JOIN ${bookFiles} rail_primary_file ON rail_primary_file.id = ${books.primaryFileId}`,
        value: sql.raw('rail_primary_file.format'),
      };
    case 'readStatus':
      return {
        prefixCte: empty,
        join: sql`LEFT JOIN ${userBookStatus} rail_ubs ON rail_ubs.book_id = ${books.id} AND rail_ubs.user_id = ${userId}`,
        value: sql`coalesce(rail_ubs.status::text, 'unread')`,
      };
    default:
      return null;
  }
}

function collapsedDiscreteSourceParts(field: SortField, userId: number): CollapsedDiscreteSourceParts | null {
  const empty = sql.raw('');
  const direct = (value: SQL): CollapsedDiscreteSourceParts => ({
    prefixCte: empty,
    baseJoin: empty,
    baseExtraSelect: empty,
    representativeExtraSelect: empty,
    value,
  });

  switch (field) {
    case 'title':
      return direct(sql.raw('r.sort_title_text'));
    // Standalone books have no series letter, matching the flat rail.
    case 'series':
      return direct(sql.raw('r.sort_series_text'));
    case 'author':
      return direct(sql.raw('r.author_sort_name'));
    case 'publisher':
      return direct(sql.raw('r.publisher'));
    case 'language':
      return {
        prefixCte: empty,
        baseJoin: empty,
        baseExtraSelect: sql`, ${bookMetadata.language} AS language`,
        representativeExtraSelect: sql`, base.language`,
        value: sql.raw('r.language'),
      };
    case 'format':
      return {
        prefixCte: empty,
        baseJoin: sql`LEFT JOIN ${bookFiles} rail_primary_file ON rail_primary_file.id = ${books.primaryFileId}`,
        baseExtraSelect: sql`, rail_primary_file.format AS rail_discrete_value`,
        representativeExtraSelect: sql`, base.rail_discrete_value`,
        value: sql.raw('r.rail_discrete_value'),
      };
    case 'readStatus':
      return {
        prefixCte: empty,
        baseJoin: sql`LEFT JOIN ${userBookStatus} rail_ubs ON rail_ubs.book_id = ${books.id} AND rail_ubs.user_id = ${userId}`,
        baseExtraSelect: sql`, coalesce(rail_ubs.status::text, 'unread') AS rail_discrete_value`,
        representativeExtraSelect: sql`, base.rail_discrete_value`,
        value: sql.raw('r.rail_discrete_value'),
      };
    default:
      return null;
  }
}

function discreteBucketsQuery(opts: { prefixCte: SQL; orderedRows: SQL; maxBuckets: number }): SQL {
  return sql`
    WITH ${opts.prefixCte}
    ordered AS MATERIALIZED (${opts.orderedRows}),
    grouped AS (
      SELECT bucket, is_unknown, min(item_index)::int AS item_index, (SELECT count(*) FROM ordered)::int AS total
      FROM ordered
      WHERE bucket IS NOT NULL
      GROUP BY bucket, is_unknown
    ),
    ranked AS (
      SELECT
        grouped.*,
        row_number() OVER (ORDER BY item_index)::int AS bucket_ordinal,
        count(*) OVER ()::int AS bucket_count
      FROM grouped
    )
    SELECT bucket, item_index, total, is_unknown
    FROM ranked
    WHERE bucket_count <= ${opts.maxBuckets}
      OR bucket_ordinal = 1
      OR bucket_ordinal = bucket_count
      OR mod(
        bucket_ordinal - 1,
        GREATEST(ceil((bucket_count - 1)::numeric / GREATEST(${opts.maxBuckets} - 1, 1))::int, 1)
      ) = 0
    ORDER BY item_index
    LIMIT ${opts.maxBuckets}
  `;
}

function temporalSourceParts(field: SortField, userId: number, readerTimeZone: string, collapsed: boolean): TemporalSourceParts | null {
  const timeZone = postgresTimeZone(readerTimeZone);
  const empty = sql.raw('');
  const direct = (value: SQL): TemporalSourceParts => ({
    prefixCte: empty,
    join: empty,
    value,
    baseExtraSelect: empty,
    representativeExtraSelect: empty,
  });

  if (field === 'lastReadAt') {
    return {
      prefixCte: empty,
      join: bookLastReadJoinSql(books.id, userId),
      value: collapsed ? sql`timezone(${timeZone}, r.rail_temporal_value)` : sql`timezone(${timeZone}, ${bookLastReadAtSql()})`,
      baseExtraSelect: collapsed ? sql`, ${bookLastReadAtSql()} AS rail_temporal_value` : empty,
      representativeExtraSelect: collapsed ? sql`, base.rail_temporal_value` : empty,
    };
  }

  if (collapsed) {
    switch (field) {
      case 'addedAt':
        return direct(sql`timezone(${timeZone}, r.sort_added_at)`);
      case 'updatedAt':
        return direct(sql`timezone(${timeZone}, r.updated_at)`);
      case 'publishedDate':
        return direct(sql`coalesce(r.published_date, make_date(r.published_year, 1, 1))::timestamp`);
      case 'publishedYear':
        return direct(sql`make_date(r.published_year, 1, 1)::timestamp`);
      case 'startedAt':
      case 'finishedAt': {
        const column = field === 'startedAt' ? sql.raw('rail_ubs.started_at') : sql.raw('rail_ubs.finished_at');
        return {
          prefixCte: empty,
          join: sql`LEFT JOIN ${userBookStatus} rail_ubs ON rail_ubs.book_id = books.id AND rail_ubs.user_id = ${userId}`,
          value: sql`timezone(${timeZone}, r.rail_temporal_value)`,
          baseExtraSelect: sql`, ${column} AS rail_temporal_value`,
          representativeExtraSelect: sql`, base.rail_temporal_value`,
        };
      }
      default:
        return null;
    }
  }

  switch (field) {
    case 'addedAt':
      return direct(sql`timezone(${timeZone}, ${books.addedAt})`);
    case 'updatedAt':
      return direct(sql`timezone(${timeZone}, ${books.updatedAt})`);
    case 'publishedDate':
      return direct(sql`coalesce(${bookMetadata.publishedDate}, make_date(${bookMetadata.publishedYear}, 1, 1))::timestamp`);
    case 'publishedYear':
      return direct(sql`make_date(${bookMetadata.publishedYear}, 1, 1)::timestamp`);
    case 'startedAt':
    case 'finishedAt': {
      const column = field === 'startedAt' ? sql.raw('rail_ubs.started_at') : sql.raw('rail_ubs.finished_at');
      return {
        prefixCte: empty,
        join: sql`LEFT JOIN ${userBookStatus} rail_ubs ON rail_ubs.book_id = ${books.id} AND rail_ubs.user_id = ${userId}`,
        value: sql`timezone(${timeZone}, ${column})`,
        baseExtraSelect: empty,
        representativeExtraSelect: empty,
      };
    }
    default:
      return null;
  }
}

function temporalBucketsQuery(opts: {
  prefixCte: SQL;
  temporalRows: SQL;
  precision: TemporalJumpBucketPrecision;
  direction: 'asc' | 'desc';
  maxBuckets: number;
}): SQL {
  const direction = sql.raw(opts.direction === 'desc' ? 'DESC' : 'ASC');
  const unit =
    opts.precision === 'year'
      ? sql`'year'::text`
      : sql`CASE
          WHEN day_span <= known_capacity THEN 'day'
          WHEN month_span <= known_capacity THEN 'month'
          ELSE 'year'
        END`;

  return sql`
    WITH ${opts.prefixCte}
    temporal_rows AS MATERIALIZED (${opts.temporalRows}),
    bounds AS (
      SELECT
        min(value::date) AS min_date,
        max(value::date) AS max_date,
        count(*)::int AS total,
        count(value)::int AS known_total,
        (count(DISTINCT extract(year FROM value)) FILTER (WHERE value IS NOT NULL))::int AS known_year_count
      FROM temporal_rows
    ),
    spans AS (
      SELECT
        bounds.*,
        GREATEST(${opts.maxBuckets} - CASE WHEN total > known_total THEN 1 ELSE 0 END, 2)::int AS known_capacity,
        COALESCE((max_date - min_date) + 1, 1)::int AS day_span,
        COALESCE(
          ((extract(year FROM max_date)::int - extract(year FROM min_date)::int) * 12)
          + extract(month FROM max_date)::int - extract(month FROM min_date)::int + 1,
          1
        )::int AS month_span,
        COALESCE(extract(year FROM max_date)::int - extract(year FROM min_date)::int + 1, 1)::int AS year_span
      FROM bounds
    ),
    resolution_seed AS (
      SELECT spans.*, ${unit} AS unit
      FROM spans
    ),
    resolution_raw AS (
      SELECT
        resolution_seed.*,
        CASE
          WHEN unit <> 'year' OR year_span <= known_capacity OR known_year_count <= known_capacity THEN 1
          ELSE GREATEST(1, ceil(year_span::numeric / GREATEST(known_capacity - 1, 1))::int)
        END AS raw_year_step
      FROM resolution_seed
    ),
    resolution_scale AS (
      SELECT
        resolution_raw.*,
        power(10::numeric, floor(log(GREATEST(raw_year_step, 1)::numeric)))::int AS step_scale
      FROM resolution_raw
    ),
    resolution AS (
      SELECT
        min_date,
        max_date,
        total,
        known_total,
        known_capacity,
        unit,
        CASE
          WHEN raw_year_step <= step_scale THEN step_scale
          WHEN raw_year_step <= step_scale * 2 THEN step_scale * 2
          WHEN raw_year_step <= step_scale * 5 THEN step_scale * 5
          ELSE step_scale * 10
        END::int AS step
      FROM resolution_scale
    ),
    bucketed AS (
      SELECT
        temporal_rows.value,
        resolution.unit,
        resolution.step,
        CASE resolution.unit
          WHEN 'day' THEN to_char(temporal_rows.value::date, 'YYYY-MM-DD')
          WHEN 'month' THEN to_char(date_trunc('month', temporal_rows.value)::date, 'YYYY-MM')
          ELSE (floor(extract(year FROM temporal_rows.value)::numeric / resolution.step) * resolution.step)::int::text
        END AS bucket
      FROM temporal_rows
      CROSS JOIN resolution
      WHERE temporal_rows.value IS NOT NULL
    ),
    known_groups AS (
      SELECT bucket, min(value) AS bucket_sort, count(*)::int AS item_count, min(unit) AS unit, min(step)::int AS step
      FROM bucketed
      GROUP BY bucket
    ),
    known_ranked AS (
      SELECT
        bucket,
        COALESCE(
          sum(item_count) OVER (
            ORDER BY bucket_sort ${direction}
            ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
          ),
          0
        )::int AS item_index,
        unit,
        step
      FROM known_groups
    ),
    result_rows AS (
      SELECT
        known_ranked.bucket,
        known_ranked.item_index,
        bounds.total,
        false AS is_unknown,
        known_ranked.unit,
        known_ranked.step
      FROM known_ranked
      CROSS JOIN bounds
      UNION ALL
      SELECT
        '__unknown__' AS bucket,
        bounds.known_total AS item_index,
        bounds.total,
        true AS is_unknown,
        resolution.unit,
        resolution.step
      FROM bounds
      CROSS JOIN resolution
      WHERE bounds.total > bounds.known_total
    )
    SELECT bucket, item_index, total, is_unknown, unit, step
    FROM result_rows
    ORDER BY item_index
  `;
}

const SERIES_METADATA_FIELDS = ['seriesName', 'seriesIndex', 'seriesUnit', 'seriesVolumeIndex'] as const;

function touchesSeriesFields(fields: Partial<typeof bookMetadata.$inferInsert>): boolean {
  return SERIES_METADATA_FIELDS.some((field) => Object.prototype.hasOwnProperty.call(fields, field));
}

@Injectable()
export class BookRepository {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Optional() private readonly seriesIdentity?: SeriesIdentityService,
    @Optional() private readonly seriesMemberships?: SeriesMembershipService,
  ) {}

  private visibleWhere(where: SQL | undefined): SQL {
    return where ? and(where, ne(books.status, 'processing'))! : ne(books.status, 'processing');
  }

  private linkCollapseParts(
    visibleWhere: SQL,
    collapseLinked: boolean,
    userId: number,
    orderBy?: SQL[],
  ): { prefixCte: SQL; where: SQL; addFolded: SQL } {
    if (!collapseLinked) return { prefixCte: sql``, where: visibleWhere, addFolded: sql`` };
    return {
      prefixCte: linkMembersCte(visibleWhere, userId, orderBy),
      where: sql`${visibleWhere} AND ${orderBy ? LINK_FOLDED_BY_SORT_SQL : LINK_FOLDED_BY_PREFERENCE_SQL}`,
      addFolded: sql` + ${LINK_FOLDED_COUNT_SQL}`,
    };
  }

  async withTransaction<T>(callback: (tx: DbTransaction) => Promise<T>): Promise<T> {
    return this.db.transaction((tx) => callback(tx));
  }

  /** Aborting `signal` stops the listing in the database, here and in the collapsed variants. */
  async findCards(opts: { where: SQL | undefined; orderBy: SQL[]; limit: number; offset: number; userId: number; signal?: AbortSignal }) {
    const { where, orderBy, limit, offset, userId, signal } = opts;
    const visibleWhere = this.visibleWhere(where);

    const rows = await runCancellable(this.db, signal, (executor) =>
      executor
        .select({
          id: books.id,
          libraryId: books.libraryId,
          status: books.status,
          coverAspectRatio: libraries.coverAspectRatio,
          primaryFileId: books.primaryFileId,
          folderPath: books.folderPath,
          addedAt: books.addedAt,
          updatedAt: books.updatedAt,
          title: bookMetadata.title,
          seriesId: bookMetadata.seriesId,
          seriesName: bookMetadata.seriesName,
          seriesIndex: bookMetadata.seriesIndex,
          seriesUnit: bookMetadata.seriesUnit,
          seriesVolumeIndex: bookMetadata.seriesVolumeIndex,
          publishedDate: bookMetadata.publishedDate,
          publishedYear: bookMetadata.publishedYear,
          language: bookMetadata.language,
          rating: userBookRatings.rating,
          ratingExact: userBookRatings.ratingExact,
          coverSource: bookMetadata.coverSource,
          lockedFields: bookMetadata.lockedFields,
          subtitle: bookMetadata.subtitle,
          publisher: bookMetadata.publisher,
          editionName: bookMetadata.editionName,
          pageCount: bookMetadata.pageCount,
          isbn13: bookMetadata.isbn13,
          hardcoverId: bookMetadata.hardcoverId,
          hardcoverEditionId: bookMetadata.hardcoverEditionId,
          metadataScore: bookMetadata.metadataScore,
          _total: sql<number>`count(*) over()`.as('_total'),
        })
        .from(books)
        .innerJoin(libraries, eq(libraries.id, books.libraryId))
        .leftJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
        .leftJoin(userBookRatings, and(eq(userBookRatings.bookId, books.id), eq(userBookRatings.userId, userId)))
        .leftJoin(bookLastReadRowsSql(userId), bookLastReadOnSql(books.id))
        .where(visibleWhere)
        .orderBy(...orderBy)
        .limit(limit)
        .offset(offset),
    );

    const total = rows.length > 0 ? rows[0]._total : await this.countWhere(visibleWhere);

    const bookRefs = rows.map((r) => ({ id: r.id, primaryFileId: r.primaryFileId ?? null }));
    const enrichment = await this.enrichBookIds(bookRefs, userId);

    return { rows, ...enrichment, total: Number(total) };
  }

  /**
   * Whether two or more books of one link group match `where`. When none do, folding linked books
   * changes nothing, so the listing runs its normal query. Bounded by the number of linked books.
   */
  async hasCollapsibleLinks(where: SQL | undefined): Promise<boolean> {
    const result = await this.db.execute<{ found: boolean }>(sql`
      SELECT EXISTS (
        SELECT 1
        FROM book_links bl
        INNER JOIN books ON books.id = bl.book_id
        LEFT JOIN book_metadata ON book_metadata.book_id = books.id
        WHERE ${this.visibleWhere(where)}
        GROUP BY bl.group_id
        HAVING count(*) > 1
      ) AS found
    `);
    return result.rows[0]?.found === true;
  }

  /**
   * `findCards` with linked books folded into one card per group. Filtering comes first, so only
   * matching members compete. The card shows the group's representative (`linkMembersCte`) at the
   * position of the member the sort puts first, or its own position for Last Read. The window
   * functions run over matching linked books only, and an anti-join drops the folded ones.
   */
  async findCardsLinkCollapsed(opts: {
    where: SQL | undefined;
    orderBy: SQL[];
    sortByRepresentative?: boolean;
    limit: number;
    offset: number;
    userId: number;
    signal?: AbortSignal;
  }): Promise<Awaited<ReturnType<BookRepository['findCards']>> & { bookTotal: number }> {
    const { where, orderBy, limit, offset, userId, signal } = opts;
    const visibleWhere = this.visibleWhere(where);
    const link = this.linkCollapseParts(visibleWhere, true, userId, opts.sortByRepresentative ? undefined : orderBy);
    const page = await runCancellable(this.db, signal, (executor) =>
      executor.execute<{ card_id: number; total_count: string; folded_count: string }>(sql`
      WITH ${link.prefixCte}
      folded AS (SELECT ${LINK_FOLDED_COUNT_SQL} AS folded_count)
      SELECT
        coalesce(rep.id, books.id) AS card_id,
        count(*) OVER () AS total_count,
        folded.folded_count
      FROM books
      LEFT JOIN book_metadata ON book_metadata.book_id = books.id
      LEFT JOIN link_members member ON member.id = books.id AND member.matched_members > 1
      LEFT JOIN link_members rep ON rep.group_id = member.group_id AND rep.pref_rn = 1
      ${bookLastReadJoinSql(sql`books.id`, userId)}
      CROSS JOIN folded
      WHERE ${link.where}
      ORDER BY ${sql.join(orderBy, sql`, `)}
      LIMIT ${limit} OFFSET ${offset}
    `),
    );

    const first = page.rows[0];
    if (!first) {
      const counts = await this.db.execute<{ book_total: string; folded_count: string }>(sql`
        WITH ${linkMembersCte(visibleWhere, userId)}
        counted AS (
          SELECT count(*) AS book_total
          FROM books
          LEFT JOIN book_metadata ON book_metadata.book_id = books.id
          WHERE ${visibleWhere}
        )
        SELECT counted.book_total, ${LINK_FOLDED_COUNT_SQL} AS folded_count FROM counted
      `);
      const bookTotal = Number(counts.rows[0]?.book_total ?? 0);
      const empty = await this.findCardsByBookIds([], userId);
      return { ...empty, total: bookTotal - Number(counts.rows[0]?.folded_count ?? 0), bookTotal };
    }

    const total = Number(first.total_count);
    const cardIds = page.rows.map((row) => Number(row.card_id));
    const cards = await this.findCards({ where: inArray(books.id, cardIds), orderBy: [], limit: cardIds.length, offset: 0, userId });
    const position = new Map(cardIds.map((id, index) => [id, index]));
    const rows = cards.rows.slice().sort((a, b) => (position.get(a.id) ?? 0) - (position.get(b.id) ?? 0));
    return { ...cards, rows, total, bookTotal: total + Number(first.folded_count) };
  }

  /** Which of these books belong to a link group. */
  async findLinkedBookIds(bookIds: number[]): Promise<number[]> {
    if (bookIds.length === 0) return [];
    const rows = await this.db.select({ bookId: bookLinks.bookId }).from(bookLinks).where(inArray(bookLinks.bookId, bookIds));
    return rows.map((row) => row.bookId);
  }

  /**
   * Which of these books have a file whose text has a built story guide: one query for the page, the
   * same test as the `storyGuide` filter. Shown to anyone who sees the book, as the guide's status is.
   */
  async findBookIdsWithStoryGuide(bookIds: number[]): Promise<Set<number>> {
    if (bookIds.length === 0) return new Set();
    const rows = await this.db
      .selectDistinct({ bookId: bookFiles.bookId })
      .from(bookFiles)
      .innerJoin(bookFileTexts, eq(bookFileTexts.fileId, bookFiles.id))
      .innerJoin(aiArtifacts, and(eq(aiArtifacts.feature, STORY_GUIDE_FEATURE), eq(aiArtifacts.subjectKey, bookFileTexts.textKey)))
      .where(inArray(bookFiles.bookId, bookIds));
    return new Set(rows.map((row) => row.bookId));
  }

  /**
   * What each card is linked with: the other present members of its group that pass `accessWhere`
   * (the viewer's libraries and content filters), with the distinct formats of their content files,
   * primary first. Cards with no such member are left out, so a hidden member leaves no trace.
   */
  async findCardLinks(bookIds: number[], accessWhere: SQL | undefined): Promise<Map<number, BookCardLinkInfo>> {
    const links = new Map<number, BookCardLinkInfo>();
    if (bookIds.length === 0) return links;
    const result = await this.db.execute<{
      card_book_id: number;
      group_id: number;
      book_id: number;
      library_id: number;
      formats: string[] | null;
    }>(sql`
      SELECT
        mine.book_id AS card_book_id,
        mine.group_id,
        books.id AS book_id,
        books.library_id,
        (
          SELECT array_agg(file_formats.format ORDER BY file_formats.rank_key)
          FROM (
            SELECT
              lower(bf.format) AS format,
              min(ARRAY[CASE WHEN bf.id = books.primary_file_id THEN 0 ELSE 1 END, coalesce(bf.sort_order, 2147483647), bf.id]) AS rank_key
            FROM book_files bf
            WHERE bf.book_id = books.id AND bf.role = 'content' AND bf.format IS NOT NULL
            GROUP BY lower(bf.format)
          ) file_formats
        ) AS formats
      FROM book_links mine
      INNER JOIN book_links bl ON bl.group_id = mine.group_id AND bl.book_id <> mine.book_id
      INNER JOIN books ON books.id = bl.book_id
      LEFT JOIN book_metadata ON book_metadata.book_id = books.id
      WHERE mine.book_id IN (${sql.join(
        bookIds.map((id) => sql`${id}`),
        sql`, `,
      )})
        AND books.status = 'present'
        AND ${accessWhere ?? sql`true`}
      ORDER BY mine.book_id, books.id
    `);

    for (const row of result.rows) {
      const cardBookId = Number(row.card_book_id);
      const formats = row.formats ?? [];
      const info = links.get(cardBookId) ?? { groupId: Number(row.group_id), books: [], memberCount: 1 };
      info.books.push({ bookId: Number(row.book_id), libraryId: Number(row.library_id), formats, mediaKind: getBookMediaKind(formats[0]) });
      info.memberCount = info.books.length + 1;
      links.set(cardBookId, info);
    }
    return links;
  }

  async findCardIds(opts: { where: SQL | undefined; orderBy: SQL[]; limit: number; offset: number; userId: number }): Promise<number[]> {
    const rows = await this.db
      .select({ id: books.id })
      .from(books)
      .innerJoin(libraries, eq(libraries.id, books.libraryId))
      .leftJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .leftJoin(userBookRatings, and(eq(userBookRatings.bookId, books.id), eq(userBookRatings.userId, opts.userId)))
      .leftJoin(bookLastReadRowsSql(opts.userId), bookLastReadOnSql(books.id))
      .where(this.visibleWhere(opts.where))
      .orderBy(...opts.orderBy)
      .limit(opts.limit)
      .offset(opts.offset);

    return rows.map((row) => row.id);
  }

  /**
   * Card files in edition order, so every card, row and search result lists a book's formats the
   * way its library ranks them. Libraries are few, so their priorities come in one small query.
   */
  private async rankCardFileRows<
    T extends { bookId: number; id: number; format: string | null; role: string; sizeBytes: number | null; mediaOverlayAvailable: boolean },
  >(fileRows: T[], bookRefs: Array<{ id: number; primaryFileId: number | null }>): Promise<T[]> {
    if (fileRows.length === 0) return fileRows;
    const bookIds = [...new Set(fileRows.map((row) => row.bookId))];
    const priorityRows = await this.db
      .select({ bookId: books.id, formatPriority: libraries.formatPriority })
      .from(books)
      .innerJoin(libraries, eq(libraries.id, books.libraryId))
      .where(inArray(books.id, bookIds));
    const priorityByBook = new Map(priorityRows.map((row) => [row.bookId, row.formatPriority as string[] | null]));
    const contextByBook = new Map(
      bookRefs.map((book) => [book.id, { formatPriority: priorityByBook.get(book.id), primaryFileId: book.primaryFileId }]),
    );
    return rankFileRowsByBook(fileRows, contextByBook);
  }

  private async enrichBookIds(bookRefs: Array<{ id: number; primaryFileId: number | null }>, userId: number) {
    const bookIds = bookRefs.map((book) => book.id);
    const primaryFileIds = bookRefs.map((book) => book.primaryFileId).filter((id): id is number => id != null);

    if (bookIds.length === 0) {
      return {
        authorRows: [] as { bookId: number; name: string }[],
        fileRows: [] as {
          bookId: number;
          id: number;
          format: string | null;
          role: string;
          sizeBytes: number | null;
          mediaOverlayAvailable: boolean;
          mediaOverlayDurationSeconds: number | null;
          mediaOverlayCheckedAt: Date | null;
        }[],
        genreRows: [] as { bookId: number; name: string }[],
        tagRows: [] as { bookId: number; name: string }[],
        progressRows: [] as { bookFileId: number; percentage: number }[],
        statusRows: [] as {
          bookId: number;
          status: string;
          source: string;
          startedAt: Date | null;
          finishedAt: Date | null;
          updatedAt: Date;
        }[],
        narratorRows: [] as { bookId: number; name: string }[],
        seriesMembershipRows: [] as CardSeriesMembershipRow[],
      };
    }

    // Keep book-card hydration below the database pool's capacity when list requests overlap.
    // Three small batches retain useful parallelism without allowing one request to claim nine connections.
    const [authorRows, unrankedFileRows, genreRows] = await Promise.all([
      this.db
        .select({ bookId: bookAuthors.bookId, name: authors.name })
        .from(bookAuthors)
        .innerJoin(authors, eq(authors.id, bookAuthors.authorId))
        .where(inArray(bookAuthors.bookId, bookIds))
        .orderBy(bookAuthors.displayOrder),
      this.db
        .select({
          bookId: bookFiles.bookId,
          id: bookFiles.id,
          format: bookFiles.format,
          role: bookFiles.role,
          sizeBytes: bookFiles.sizeBytes,
          relPath: bookFiles.relPath,
          mediaOverlayAvailable: bookFiles.mediaOverlayAvailable,
          mediaOverlayDurationSeconds: bookFiles.mediaOverlayDurationSeconds,
          mediaOverlayCheckedAt: bookFiles.mediaOverlayCheckedAt,
        })
        .from(bookFiles)
        .where(inArray(bookFiles.bookId, bookIds))
        .orderBy(asc(bookFiles.bookId), asc(bookFiles.sortOrder), asc(bookFiles.id)),
      this.db
        .select({ bookId: bookGenres.bookId, name: genres.name })
        .from(bookGenres)
        .innerJoin(genres, eq(genres.id, bookGenres.genreId))
        .where(inArray(bookGenres.bookId, bookIds)),
    ]);

    const fileRows = await this.rankCardFileRows(unrankedFileRows, bookRefs);

    const [tagRows, narratorRows, seriesMembershipRows] = await Promise.all([
      this.db
        .select({ bookId: bookTags.bookId, name: tags.name })
        .from(bookTags)
        .innerJoin(tags, eq(tags.id, bookTags.tagId))
        .where(inArray(bookTags.bookId, bookIds)),
      this.db
        .select({ bookId: bookNarrators.bookId, name: narrators.name })
        .from(bookNarrators)
        .innerJoin(narrators, eq(narrators.id, bookNarrators.narratorId))
        .where(inArray(bookNarrators.bookId, bookIds))
        .orderBy(bookNarrators.displayOrder),
      this.db
        .select({
          bookId: bookSeriesMemberships.bookId,
          seriesId: bookSeriesMemberships.seriesId,
          seriesName: bookSeries.name,
          seriesIndex: bookSeriesMemberships.seriesIndex,
          unit: bookSeriesMemberships.seriesUnit,
          volumeIndex: bookSeriesMemberships.seriesVolumeIndex,
          displayOrder: bookSeriesMemberships.displayOrder,
          expectedBookCount: bookSeries.expectedBookCount,
          kind: bookSeries.kind,
          publishedDate: bookMetadata.publishedDate,
          publishedYear: bookMetadata.publishedYear,
          publishedDatePrecision: bookMetadata.publishedDatePrecision,
          issueEndDate: bookMetadata.issueEndDate,
          issueNumberEnd: bookMetadata.issueNumberEnd,
          issueLabel: bookMetadata.issueLabel,
          issueSpecial: bookMetadata.issueSpecial,
        })
        .from(bookSeriesMemberships)
        .innerJoin(bookSeries, eq(bookSeries.id, bookSeriesMemberships.seriesId))
        .innerJoin(bookMetadata, eq(bookMetadata.bookId, bookSeriesMemberships.bookId))
        .where(inArray(bookSeriesMemberships.bookId, bookIds))
        .orderBy(asc(bookSeriesMemberships.bookId), asc(bookSeriesMemberships.displayOrder), asc(bookSeriesMemberships.seriesId)),
    ]);

    const [statusRows, fileProgressRows, audiobookProgressRows] = await Promise.all([
      this.db
        .select({
          bookId: userBookStatus.bookId,
          status: userBookStatus.status,
          source: userBookStatus.source,
          startedAt: userBookStatus.startedAt,
          finishedAt: userBookStatus.finishedAt,
          updatedAt: userBookStatus.updatedAt,
        })
        .from(userBookStatus)
        .where(and(eq(userBookStatus.userId, userId), inArray(userBookStatus.bookId, bookIds))),
      primaryFileIds.length > 0
        ? this.db
            .select({
              bookFileId: readingProgress.bookFileId,
              percentage: readingProgress.percentage,
              lastReadAt: readingProgress.lastReadAt,
            })
            .from(readingProgress)
            .where(and(eq(readingProgress.userId, userId), inArray(readingProgress.bookFileId, primaryFileIds)))
        : Promise.resolve([] as { bookFileId: number; percentage: number; lastReadAt: Date }[]),
      this.db
        .select({
          bookId: audiobookProgress.bookId,
          percentage: audiobookProgress.percentage,
          updatedAt: audiobookProgress.updatedAt,
        })
        .from(audiobookProgress)
        .where(and(eq(audiobookProgress.userId, userId), inArray(audiobookProgress.bookId, bookIds))),
    ]);

    const fileProgressById = new Map(fileProgressRows.map((row) => [row.bookFileId, row]));
    const audiobookProgressByBookId = new Map(audiobookProgressRows.map((row) => [row.bookId, row]));
    const progressRows = bookRefs.flatMap((book) => {
      if (book.primaryFileId == null) return [];

      const fileProgress = fileProgressById.get(book.primaryFileId);
      const audioProgress = audiobookProgressByBookId.get(book.id);
      if (!fileProgress && !audioProgress) return [];

      const mergedPercentage =
        fileProgress && audioProgress
          ? fileProgress.lastReadAt >= audioProgress.updatedAt
            ? fileProgress.percentage
            : audioProgress.percentage
          : (fileProgress?.percentage ?? audioProgress?.percentage ?? null);

      return [{ bookFileId: book.primaryFileId, percentage: mergedPercentage }];
    });

    return { authorRows, fileRows, genreRows, tagRows, progressRows, statusRows, narratorRows, seriesMembershipRows };
  }

  async findCardsByBookIds(bookIds: number[], userId: number) {
    if (bookIds.length === 0) {
      return {
        rows: [],
        authorRows: [],
        fileRows: [],
        genreRows: [],
        tagRows: [],
        progressRows: [],
        statusRows: [],
        narratorRows: [],
        seriesMembershipRows: [],
        total: 0,
      };
    }

    return this.findCards({
      where: inArray(books.id, bookIds),
      orderBy: [],
      limit: bookIds.length,
      offset: 0,
      userId,
    });
  }

  async findCardsCollapsed(opts: {
    where: SQL | undefined;
    sort: SortSpec[];
    limit: number;
    offset: number;
    userId: number;
    customFieldTypes?: CustomMetadataFieldTypeMap;
    defaultCollectionId?: number;
    randomSeed?: number;
    /** Fold linked books to their representative before series are grouped, so no series counts one twice. */
    collapseLinked?: boolean;
    titleOrder?: TitleOrderMode;
    signal?: AbortSignal;
  }): Promise<{
    rows: Array<{
      id: number;
      status: string;
      coverAspectRatio: string;
      primaryFileId: number | null;
      folderPath: string;
      addedAt: Date;
      updatedAt: Date;
      title: string | null;
      seriesName: string | null;
      seriesId: number | null;
      seriesIndex: string | null;
      publishedDate: string | null;
      publishedYear: number | null;
      language: string | null;
      rating: number | null;
      ratingExact?: number | null;
      metadataScore: number | null;
      coverSource: string | null;
      lockedFields: string[] | null;
      subtitle: string | null;
      publisher: string | null;
      editionName: string | null;
      pageCount: number | null;
      isbn13: string | null;
      hardcoverId: string | null;
      hardcoverEditionId: string | null;
      bookCount: number | null;
      readCount: number | null;
      coverBookIds: number[] | null;
      coverUpdatedAtByBookId: Record<number, Date | null> | null;
      seriesLatestAddedAt: Date | null;
      firstVolumeBookId: number | null;
      latestVolumeBookId: number | null;
      firstUnreadBookId: number | null;
      firstIssueYear: number | null;
      lastIssueYear: number | null;
    }>;
    authorRows: { bookId: number; name: string }[];
    fileRows: {
      bookId: number;
      id: number;
      format: string | null;
      role: string;
      sizeBytes: number | null;
      mediaOverlayAvailable: boolean;
      mediaOverlayDurationSeconds: number | null;
      mediaOverlayCheckedAt: Date | null;
    }[];
    genreRows: { bookId: number; name: string }[];
    tagRows: { bookId: number; name: string }[];
    progressRows: { bookFileId: number; percentage: number | null }[];
    statusRows: {
      bookId: number;
      status: string;
      source: string;
      startedAt: Date | null;
      finishedAt: Date | null;
      updatedAt: Date;
    }[];
    narratorRows: { bookId: number; name: string }[];
    seriesMembershipRows: CardSeriesMembershipRow[];
    total: number;
    /** `bookTotal` with linked editions counted once when the listing folds them. */
    workTotal: number;
    bookTotal: number;
  }> {
    const { where, sort, limit, offset, userId, defaultCollectionId } = opts;
    if (defaultCollectionId !== undefined && (!Number.isSafeInteger(defaultCollectionId) || defaultCollectionId <= 0)) {
      throw new BadRequestException('Invalid default collection id');
    }
    const visibleWhere = this.visibleWhere(where);
    const link = this.linkCollapseParts(visibleWhere, opts.collapseLinked === true, userId);
    const orderBy = BookQueryBuilder.buildCollapseOrderBy(sort, userId, opts.customFieldTypes, { randomSeed: opts.randomSeed });
    // The collectionOrder branch of the order by names sort_collection_position, so the column has
    // to exist even for the library and smart scope queries that can never sort on it.
    const collectionPosition =
      defaultCollectionId === undefined
        ? sql`NULL::bigint`
        : sql`(
            SELECT ${collectionBooks.position}
            FROM ${collectionBooks}
            WHERE ${collectionBooks.collectionId} = ${defaultCollectionId}
              AND ${collectionBooks.bookId} = ${books.id}
          )`;

    const result = await runCancellable(this.db, opts.signal, (executor) =>
      executor.execute<CollapsedRawRow>(sql`
      WITH ${link.prefixCte}
      base_rows AS (
        SELECT
          books.id,
          books.library_id,
          books.status,
          libraries.cover_aspect_ratio,
          books.primary_file_id,
          books.primary_author_sort_name,
          books.folder_path,
          books.added_at,
          books.updated_at,
          book_metadata.title,
          book_metadata.series_id,
          book_metadata.series_name,
          book_metadata.series_index,
          book_metadata.series_unit,
          book_metadata.series_volume_index,
          book_metadata.series_order_date,
          ${IS_PERIODICAL_SQL} AS is_periodical,
          book_metadata.published_date,
          book_metadata.published_year,
          book_metadata.original_published_year,
          book_metadata.language,
          book_metadata.cover_source,
          book_metadata.locked_fields,
          book_metadata.publisher,
          book_metadata.edition_name,
          book_metadata.page_count,
          book_metadata.subtitle,
          book_metadata.isbn13,
          book_metadata.hardcover_id,
          book_metadata.hardcover_edition_id,
          book_metadata.metadata_score,
          ${collectionPosition} AS collection_position,
          ${collapsedOrderBaseSelectSql(opts.titleOrder)}
        FROM books
        INNER JOIN libraries ON libraries.id = books.library_id
        LEFT JOIN book_metadata ON book_metadata.book_id = books.id
        ${LEAD_SERIES_JOIN_SQL}
        WHERE ${link.where}
      ),
      series_agg AS (
        SELECT
          base.series_id,
          base.library_id,
          COUNT(*) AS book_count,
          SUM(CASE WHEN user_book_status.status = 'read' THEN 1 ELSE 0 END) AS read_count,
          MAX(base.added_at) AS latest_added_at,
          MIN(base.collection_position) AS first_collection_position,
          EXTRACT(YEAR FROM MIN(base.series_order_date))::int AS first_issue_year,
          EXTRACT(YEAR FROM MAX(base.series_order_date))::int AS last_issue_year
        FROM base_rows base
        LEFT JOIN user_book_status ON user_book_status.book_id = base.id AND user_book_status.user_id = ${userId}
        WHERE base.series_id IS NOT NULL
        GROUP BY base.series_id, base.library_id
      ),
      series_cover_candidates AS (
        SELECT
          base.series_id,
          base.library_id,
          base.id,
          ROW_NUMBER() OVER (
            PARTITION BY base.series_id, base.library_id
            ORDER BY ${sql.raw(seriesLeadOrderBySql('base'))}
          ) AS rn
        FROM base_rows base
        WHERE base.series_id IS NOT NULL
      ),
      series_covers AS (
        SELECT
          scc.series_id,
          scc.library_id,
          COALESCE(
            ARRAY_AGG(scc.id ORDER BY scc.rn) FILTER (WHERE scc.rn <= 4),
            ARRAY[]::int[]
          ) AS cover_book_ids
        FROM series_cover_candidates scc
        GROUP BY scc.series_id, scc.library_id
      ),
      series_first_volume AS (
        SELECT scc.series_id, scc.library_id, scc.id AS first_volume_book_id
        FROM series_cover_candidates scc
        WHERE scc.rn = 1
      ),
      series_latest_volume AS (
        SELECT slv.series_id, slv.library_id, slv.id AS latest_volume_book_id
        FROM (
          SELECT
            base.series_id,
            base.library_id,
            base.id,
            ROW_NUMBER() OVER (
              PARTITION BY base.series_id, base.library_id
              ORDER BY ${sql.raw(seriesLatestOrderBySql('base'))}
            ) AS rn
          FROM base_rows base
          WHERE base.series_id IS NOT NULL
        ) slv
        WHERE slv.rn = 1
      ),
      series_first_unread AS (
        SELECT sfu.series_id, sfu.library_id, sfu.id AS first_unread_book_id
        FROM (
          SELECT
            base.series_id,
            base.library_id,
            base.id,
            ROW_NUMBER() OVER (
              PARTITION BY base.series_id, base.library_id
              ORDER BY ${sql.raw(seriesLeadOrderBySql('base'))}
            ) AS rn
          FROM base_rows base
          LEFT JOIN user_book_status ubs ON ubs.book_id = base.id AND ubs.user_id = ${userId}
          WHERE base.series_id IS NOT NULL
            AND ubs.status IS DISTINCT FROM 'read'
        ) sfu
        WHERE sfu.rn = 1
      ),
      series_cover_version_ids AS (
        SELECT scc.series_id, scc.library_id, scc.id
        FROM series_cover_candidates scc
        WHERE scc.rn <= 4
        UNION
        SELECT sfv.series_id, sfv.library_id, sfv.first_volume_book_id AS id
        FROM series_first_volume sfv
        UNION
        SELECT slv.series_id, slv.library_id, slv.latest_volume_book_id AS id
        FROM series_latest_volume slv
        UNION
        SELECT sfu.series_id, sfu.library_id, sfu.first_unread_book_id AS id
        FROM series_first_unread sfu
      ),
      series_cover_versions AS (
        SELECT
          scvi.series_id,
          scvi.library_id,
          COALESCE(JSONB_OBJECT_AGG(scvi.id::text, base.updated_at), '{}'::jsonb) AS cover_updated_at_by_book_id
        FROM series_cover_version_ids scvi
        INNER JOIN base_rows base
          ON base.id = scvi.id
          AND base.series_id = scvi.series_id
          AND base.library_id = scvi.library_id
        GROUP BY scvi.series_id, scvi.library_id
      ),
      representatives AS (
        SELECT
          base.id,
          base.library_id,
          base.status,
          base.cover_aspect_ratio,
          base.primary_file_id,
          base.folder_path,
          base.added_at,
          base.updated_at,
          base.title,
          base.series_id,
          base.series_name,
          base.series_index,
          base.series_unit,
          base.series_volume_index,
          base.series_order_date,
          base.published_date,
          base.published_year,
          base.original_published_year,
          base.language,
          ubr.rating,
          ubr.rating_exact,
          ${sql.raw(COLLAPSE_CAWPILE_COLUMNS_SQL)},
          base.cover_source,
          base.locked_fields,
          base.publisher,
          base.edition_name,
          base.page_count,
          base.subtitle,
          base.isbn13,
          base.hardcover_id,
          base.hardcover_edition_id,
          base.metadata_score,
          base.primary_author_sort_name AS author_sort_name,
          ${COLLAPSED_ORDER_REPRESENTATIVE_SQL},
          COALESCE(sa.latest_added_at, base.added_at) AS sort_added_at,
          COALESCE(sa.first_collection_position, base.collection_position) AS sort_collection_position,
          sa.book_count,
          sa.read_count,
          sc.cover_book_ids,
          scv.cover_updated_at_by_book_id,
          sfv.first_volume_book_id,
          slv2.latest_volume_book_id,
          sfu2.first_unread_book_id,
          sa.first_issue_year,
          sa.last_issue_year
        FROM base_rows base
        LEFT JOIN user_book_ratings ubr ON ubr.book_id = base.id AND ubr.user_id = ${userId}
        LEFT JOIN series_agg sa
          ON sa.series_id = base.series_id
          AND sa.library_id = base.library_id
        LEFT JOIN series_covers sc
          ON sc.series_id = sa.series_id
          AND sc.library_id = sa.library_id
        LEFT JOIN series_cover_versions scv
          ON scv.series_id = sa.series_id
          AND scv.library_id = sa.library_id
        LEFT JOIN series_first_volume sfv
          ON sfv.series_id = base.series_id
          AND sfv.library_id = base.library_id
        LEFT JOIN series_latest_volume slv2
          ON slv2.series_id = base.series_id
          AND slv2.library_id = base.library_id
        LEFT JOIN series_first_unread sfu2
          ON sfu2.series_id = base.series_id
          AND sfu2.library_id = base.library_id
        WHERE base.series_id IS NULL OR sfv.first_volume_book_id = base.id
      ),
      totals AS (
        SELECT
          COUNT(*) AS total_count,
          COALESCE(SUM(COALESCE(book_count, 1)), 0) AS work_total,
          COALESCE(SUM(COALESCE(book_count, 1)), 0)${link.addFolded} AS book_total
        FROM representatives
      )
      SELECT r.*, totals.total_count, totals.work_total, totals.book_total
      FROM totals
      LEFT JOIN LATERAL (
        SELECT r.*
        FROM representatives r
        ${bookLastReadJoinSql(sql`r.id`, userId)}
        ORDER BY ${orderBy}
        LIMIT ${limit} OFFSET ${offset}
      ) r ON true
      ${bookLastReadJoinSql(sql`r.id`, userId)}
      ORDER BY ${orderBy}
    `),
    );

    const queryRows = result.rows as CollapsedRawRow[];
    const total = Number(queryRows[0]?.total_count ?? 0);
    const workTotal = Number(queryRows[0]?.work_total ?? 0);
    const bookTotal = Number(queryRows[0]?.book_total ?? 0);
    const rawRows = queryRows.filter((row): row is CollapsedRawRow & { id: number } => row.id !== null);

    const mappedRows = rawRows.map((r) => ({
      id: r.id,
      libraryId: r.library_id,
      status: r.status,
      coverAspectRatio: r.cover_aspect_ratio,
      primaryFileId: r.primary_file_id,
      folderPath: r.folder_path,
      addedAt: parsePgTimestamptz(r.added_at),
      updatedAt: parsePgTimestamptz(r.updated_at),
      title: r.title,
      seriesId: r.series_id,
      seriesName: r.series_name,
      seriesIndex: r.series_index,
      publishedDate: r.published_date,
      publishedYear: r.published_year,
      language: r.language,
      rating: r.rating,
      ratingExact: r.rating_exact,
      metadataScore: r.metadata_score !== null ? Number(r.metadata_score) : null,
      coverSource: r.cover_source,
      lockedFields: r.locked_fields,
      subtitle: r.subtitle,
      publisher: r.publisher,
      editionName: r.edition_name,
      pageCount: r.page_count !== null ? Number(r.page_count) : null,
      isbn13: r.isbn13,
      hardcoverId: r.hardcover_id,
      hardcoverEditionId: r.hardcover_edition_id,
      bookCount: r.book_count !== null ? Number(r.book_count) : null,
      readCount: r.read_count !== null ? Number(r.read_count) : null,
      coverBookIds: r.cover_book_ids,
      coverUpdatedAtByBookId: parseDateByBookId(r.cover_updated_at_by_book_id),
      seriesLatestAddedAt: r.sort_added_at ? parsePgTimestamptz(r.sort_added_at) : null,
      firstVolumeBookId: r.first_volume_book_id ?? null,
      latestVolumeBookId: r.latest_volume_book_id ?? null,
      firstUnreadBookId: r.first_unread_book_id ?? null,
      firstIssueYear: r.first_issue_year ?? null,
      lastIssueYear: r.last_issue_year ?? null,
    }));

    const bookRefs = mappedRows.map((row) => ({ id: row.id, primaryFileId: row.primaryFileId ?? null }));
    const enrichment = await this.enrichBookIds(bookRefs, userId);

    return { rows: mappedRows, ...enrichment, total, workTotal, bookTotal };
  }

  async findJumpBuckets(opts: {
    where: SQL | undefined;
    field: SortField;
    kind: Exclude<JumpBucketKind, 'temporal'>;
    userId: number;
    maxBuckets: number;
    orderBy: SQL[];
    collapseLinked?: boolean;
    sortByRepresentative?: boolean;
    titleOrder?: TitleOrderMode;
  }): Promise<JumpBucketsResponse> {
    const source = flatDiscreteSourceParts(opts.field, opts.userId, opts.titleOrder);
    if (!source) return { buckets: [], total: 0, kind: opts.kind, granularity: null };
    const visibleWhere = this.visibleWhere(opts.where);
    const link = this.linkCollapseParts(
      visibleWhere,
      opts.collapseLinked === true,
      opts.userId,
      opts.sortByRepresentative ? undefined : opts.orderBy,
    );
    const bucketExpr =
      opts.kind === 'letter'
        ? letterJumpBucketExpr(source.value, opts.field === 'title' || opts.field === 'series')
        : sql`coalesce((${source.value})::text, '__unknown__')`;
    const isUnknownExpr = opts.kind === 'category' ? sql`${source.value} IS NULL` : sql`false`;
    const result = await this.db.execute<DiscreteJumpBucketRawRow>(
      discreteBucketsQuery({
        prefixCte: sql`${source.prefixCte} ${link.prefixCte}`,
        orderedRows: sql`
        SELECT
          ${bucketExpr} AS bucket,
          ${isUnknownExpr} AS is_unknown,
          (ROW_NUMBER() OVER (ORDER BY ${sql.join(opts.orderBy, sql`, `)}) - 1) AS item_index
        FROM ${books}
        LEFT JOIN ${bookMetadata} ON ${bookMetadata.bookId} = ${books.id}
        ${source.join}
        ${bookLastReadJoinSql(books.id, opts.userId)}
        WHERE ${link.where}
      `,
        maxBuckets: opts.maxBuckets,
      }),
    );

    return this.mapDiscreteJumpBucketRows(result.rows, opts.kind);
  }

  async findTemporalJumpBuckets(opts: {
    where: SQL | undefined;
    field: SortField;
    direction: 'asc' | 'desc';
    precision: TemporalJumpBucketPrecision;
    userId: number;
    timeZone: string;
    maxBuckets: number;
    /** The listing's order, or null to fold at the representative. */
    linkCollapseOrderBy?: SQL[] | null;
  }): Promise<JumpBucketsResponse> {
    const source = temporalSourceParts(opts.field, opts.userId, opts.timeZone, false);
    if (!source) return { buckets: [], total: 0, kind: 'temporal', granularity: null };

    const visibleWhere = this.visibleWhere(opts.where);
    const link = this.linkCollapseParts(visibleWhere, opts.linkCollapseOrderBy !== undefined, opts.userId, opts.linkCollapseOrderBy ?? undefined);
    const temporalRows = sql`
      SELECT ${source.value} AS value
      FROM ${books}
      LEFT JOIN ${bookMetadata} ON ${bookMetadata.bookId} = ${books.id}
      ${source.join}
      WHERE ${link.where}
    `;
    const result = await this.db.execute<TemporalJumpBucketRawRow>(
      temporalBucketsQuery({
        prefixCte: sql`${source.prefixCte} ${link.prefixCte}`,
        temporalRows,
        precision: opts.precision,
        direction: opts.direction,
        maxBuckets: opts.maxBuckets,
      }),
    );

    return this.mapTemporalJumpBucketRows(result.rows);
  }

  // The representatives CTE mirrors findCardsCollapsed's representative
  // selection (same group key, same pick order) but only projects the columns
  // buildCollapseOrderBy can reference as aliases or via r.* correlated
  // subqueries.
  async findJumpBucketsCollapsed(opts: {
    where: SQL | undefined;
    field: SortField;
    kind: Exclude<JumpBucketKind, 'temporal'>;
    sort: SortSpec[];
    userId: number;
    maxBuckets: number;
    customFieldTypes?: CustomMetadataFieldTypeMap;
    randomSeed?: number;
    collapseLinked?: boolean;
    titleOrder?: TitleOrderMode;
  }): Promise<JumpBucketsResponse> {
    const source = collapsedDiscreteSourceParts(opts.field, opts.userId);
    if (!source) return { buckets: [], total: 0, kind: opts.kind, granularity: null };
    const link = this.linkCollapseParts(this.visibleWhere(opts.where), opts.collapseLinked === true, opts.userId);
    const orderBy = BookQueryBuilder.buildCollapseOrderBy(opts.sort, opts.userId, opts.customFieldTypes, { randomSeed: opts.randomSeed });
    const bucketExpr =
      opts.kind === 'letter'
        ? letterJumpBucketExpr(source.value, opts.field === 'title' || opts.field === 'series')
        : sql`coalesce((${source.value})::text, '__unknown__')`;
    const isUnknownExpr = opts.kind === 'category' ? sql`${source.value} IS NULL` : sql`false`;
    const result = await this.db.execute<DiscreteJumpBucketRawRow>(
      discreteBucketsQuery({
        prefixCte: sql`
      ${source.prefixCte}
      ${link.prefixCte}
      base_rows AS MATERIALIZED (
        SELECT
          books.id,
          books.library_id,
          books.primary_file_id,
          books.primary_author_sort_name,
          books.added_at,
          books.updated_at,
          book_metadata.title,
          book_metadata.series_id,
          book_metadata.series_name,
          book_metadata.series_index,
          book_metadata.series_unit,
          book_metadata.series_volume_index,
          book_metadata.series_order_date,
          ${IS_PERIODICAL_SQL} AS is_periodical,
          book_metadata.published_date,
          book_metadata.published_year,
          book_metadata.original_published_year,
          book_metadata.publisher,
          book_metadata.page_count,
          book_metadata.metadata_score,
          ${collapsedOrderBaseSelectSql(opts.titleOrder)}
          ${source.baseExtraSelect}
        FROM books
        LEFT JOIN book_metadata ON book_metadata.book_id = books.id
        ${LEAD_SERIES_JOIN_SQL}
        ${source.baseJoin}
        WHERE ${link.where}
      ),
      series_latest AS (
        SELECT
          base.series_id,
          base.library_id,
          MAX(base.added_at) AS latest_added_at
        FROM base_rows base
        WHERE base.series_id IS NOT NULL
        GROUP BY base.series_id, base.library_id
      ),
      ${SERIES_LEAD_CTE_SQL}
      representatives AS (
        SELECT
          base.id,
          base.primary_file_id,
          base.updated_at,
          base.series_index,
          base.series_unit,
          base.series_volume_index,
          base.series_order_date,
          base.published_date,
          base.published_year,
          base.original_published_year,
          base.publisher,
          base.page_count,
          base.metadata_score,
          ubr.rating,
          ${sql.raw(COLLAPSE_CAWPILE_COLUMNS_SQL)},
          base.primary_author_sort_name AS author_sort_name,
          ${COLLAPSED_ORDER_REPRESENTATIVE_SQL},
          COALESCE(sl.latest_added_at, base.added_at) AS sort_added_at
          ${source.representativeExtraSelect}
        FROM base_rows base
        LEFT JOIN user_book_ratings ubr ON ubr.book_id = base.id AND ubr.user_id = ${opts.userId}
        LEFT JOIN series_latest sl
          ON sl.series_id = base.series_id
          AND sl.library_id = base.library_id
        WHERE ${COLLAPSE_REPRESENTATIVE_WHERE_SQL}
      ),
      `,
        orderedRows: sql`
        SELECT
          ${bucketExpr} AS bucket,
          ${isUnknownExpr} AS is_unknown,
          (ROW_NUMBER() OVER (ORDER BY ${orderBy}) - 1) AS item_index
        FROM representatives r
        ${bookLastReadJoinSql(sql`r.id`, opts.userId)}
      `,
        maxBuckets: opts.maxBuckets,
      }),
    );

    return this.mapDiscreteJumpBucketRows(result.rows, opts.kind);
  }

  async findTemporalJumpBucketsCollapsed(opts: {
    where: SQL | undefined;
    field: SortField;
    direction: 'asc' | 'desc';
    precision: TemporalJumpBucketPrecision;
    userId: number;
    timeZone: string;
    maxBuckets: number;
    collapseLinked?: boolean;
  }): Promise<JumpBucketsResponse> {
    const source = temporalSourceParts(opts.field, opts.userId, opts.timeZone, true);
    if (!source) return { buckets: [], total: 0, kind: 'temporal', granularity: null };

    const link = this.linkCollapseParts(this.visibleWhere(opts.where), opts.collapseLinked === true, opts.userId);
    const empty = sql.raw('');
    const usesSeriesLatest = opts.field === 'addedAt';
    const seriesLatestCte = usesSeriesLatest
      ? sql`series_latest AS (
          SELECT base.series_id, base.library_id, max(base.added_at) AS latest_added_at
          FROM base_rows base
          WHERE base.series_id IS NOT NULL
          GROUP BY base.series_id, base.library_id
        ),`
      : empty;
    const seriesLatestJoin = usesSeriesLatest
      ? sql`LEFT JOIN series_latest sl ON sl.series_id = base.series_id AND sl.library_id = base.library_id`
      : empty;
    const sortAddedAt = usesSeriesLatest ? sql`coalesce(sl.latest_added_at, base.added_at)` : sql`base.added_at`;
    const prefixCte = sql`
      ${source.prefixCte}
      ${link.prefixCte}
      base_rows AS MATERIALIZED (
        SELECT
          ${books.id} AS id,
          ${books.libraryId} AS library_id,
          ${books.addedAt} AS added_at,
          ${books.updatedAt} AS updated_at,
          ${bookMetadata.seriesId} AS series_id,
          ${bookMetadata.seriesIndex} AS series_index,
          ${bookMetadata.seriesUnit} AS series_unit,
          ${bookMetadata.seriesVolumeIndex} AS series_volume_index,
          ${bookMetadata.seriesOrderDate} AS series_order_date,
          ${IS_PERIODICAL_SQL} AS is_periodical,
          ${bookMetadata.publishedDate} AS published_date,
          ${bookMetadata.publishedYear} AS published_year
          ${source.baseExtraSelect}
        FROM ${books}
        LEFT JOIN ${bookMetadata} ON ${bookMetadata.bookId} = ${books.id}
        ${LEAD_SERIES_JOIN_SQL}
        ${source.join}
        WHERE ${link.where}
      ),
      ${seriesLatestCte}
      ${SERIES_LEAD_CTE_SQL}
      representatives AS (
        SELECT
          base.id,
          base.updated_at,
          base.published_date,
          base.published_year,
          ${sortAddedAt} AS sort_added_at
          ${source.representativeExtraSelect}
        FROM base_rows base
        ${seriesLatestJoin}
        WHERE ${COLLAPSE_REPRESENTATIVE_WHERE_SQL}
      ),
    `;
    const result = await this.db.execute<TemporalJumpBucketRawRow>(
      temporalBucketsQuery({
        prefixCte,
        temporalRows: sql`SELECT ${source.value} AS value FROM representatives r`,
        precision: opts.precision,
        direction: opts.direction,
        maxBuckets: opts.maxBuckets,
      }),
    );

    return this.mapTemporalJumpBucketRows(result.rows);
  }

  private mapDiscreteJumpBucketRows(rows: DiscreteJumpBucketRawRow[], kind: Exclude<JumpBucketKind, 'temporal'>): JumpBucketsResponse {
    return {
      buckets: rows.map((row) => ({
        key: row.bucket,
        label: row.bucket,
        index: Number(row.item_index),
        ...(row.is_unknown ? { isUnknown: true } : {}),
      })),
      total: rows.length > 0 ? Number(rows[0].total) : 0,
      kind,
      granularity: null,
    };
  }

  private mapTemporalJumpBucketRows(rows: TemporalJumpBucketRawRow[]): JumpBucketsResponse {
    const first = rows[0];
    return {
      buckets: rows.map((row) => ({
        key: row.bucket,
        label: row.bucket,
        index: Number(row.item_index),
        ...(row.is_unknown ? { isUnknown: true } : {}),
      })),
      total: first ? Number(first.total) : 0,
      kind: 'temporal',
      granularity: first ? { unit: first.unit, step: Number(first.step) } : null,
    };
  }

  async findById(id: number) {
    const [book] = await this.db
      .select()
      .from(books)
      .leftJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .leftJoin(libraries, eq(libraries.id, books.libraryId))
      .where(eq(books.id, id))
      .limit(1);

    if (!book) return null;

    const [authorRows, genreRows, tagRows, fileRows, narratorRows, seriesMembershipRows, communityRatingRows] = await Promise.all([
      this.db
        .select({ id: authors.id, name: authors.name, sortName: authors.sortName })
        .from(bookAuthors)
        .innerJoin(authors, eq(authors.id, bookAuthors.authorId))
        .where(eq(bookAuthors.bookId, id))
        .orderBy(bookAuthors.displayOrder),
      this.db
        .select({ id: genres.id, name: genres.name })
        .from(bookGenres)
        .innerJoin(genres, eq(genres.id, bookGenres.genreId))
        .where(eq(bookGenres.bookId, id)),
      this.db.select({ id: tags.id, name: tags.name }).from(bookTags).innerJoin(tags, eq(tags.id, bookTags.tagId)).where(eq(bookTags.bookId, id)),
      this.db
        .select({
          id: bookFiles.id,
          format: bookFiles.format,
          role: bookFiles.role,
          sizeBytes: bookFiles.sizeBytes,
          absolutePath: bookFiles.absolutePath,
          createdAt: bookFiles.createdAt,
          updatedAt: bookFiles.updatedAt,
          fileHash: bookFiles.fileHash,
          durationSeconds: bookFiles.durationSeconds,
          sortOrder: bookFiles.sortOrder,
          mediaOverlayAvailable: bookFiles.mediaOverlayAvailable,
          mediaOverlayDurationSeconds: bookFiles.mediaOverlayDurationSeconds,
          mediaOverlayCheckedAt: bookFiles.mediaOverlayCheckedAt,
        })
        .from(bookFiles)
        .where(eq(bookFiles.bookId, id))
        .orderBy(asc(bookFiles.sortOrder), asc(bookFiles.id)),
      this.db
        .select({ id: narrators.id, name: narrators.name, sortName: narrators.sortName, displayOrder: bookNarrators.displayOrder })
        .from(bookNarrators)
        .innerJoin(narrators, eq(narrators.id, bookNarrators.narratorId))
        .where(eq(bookNarrators.bookId, id))
        .orderBy(bookNarrators.displayOrder),
      this.db
        .select({
          seriesId: bookSeriesMemberships.seriesId,
          seriesName: bookSeries.name,
          seriesIndex: bookSeriesMemberships.seriesIndex,
          unit: bookSeriesMemberships.seriesUnit,
          volumeIndex: bookSeriesMemberships.seriesVolumeIndex,
          displayOrder: bookSeriesMemberships.displayOrder,
          expectedBookCount: bookSeries.expectedBookCount,
          kind: bookSeries.kind,
        })
        .from(bookSeriesMemberships)
        .innerJoin(bookSeries, eq(bookSeries.id, bookSeriesMemberships.seriesId))
        .where(eq(bookSeriesMemberships.bookId, id))
        .orderBy(asc(bookSeriesMemberships.displayOrder), asc(bookSeriesMemberships.seriesId)),
      this.db
        .select({
          provider: bookCommunityRatings.provider,
          rating: bookCommunityRatings.rating,
          ratingCount: bookCommunityRatings.ratingCount,
          updatedAt: bookCommunityRatings.updatedAt,
        })
        .from(bookCommunityRatings)
        .where(eq(bookCommunityRatings.bookId, id))
        .orderBy(asc(bookCommunityRatings.provider)),
    ]);

    return { book, authorRows, genreRows, tagRows, fileRows, narratorRows, seriesMembershipRows, communityRatingRows };
  }

  async findRatingByBookAndUser(bookId: number, userId: number): Promise<number | null> {
    const [row] = await this.db
      .select({ rating: userBookRatings.rating, ratingExact: userBookRatings.ratingExact })
      .from(userBookRatings)
      .where(and(eq(userBookRatings.bookId, bookId), eq(userBookRatings.userId, userId)))
      .limit(1);
    return row?.ratingExact ?? row?.rating ?? null;
  }

  async findCawpileByBookAndUser(bookId: number, userId: number): Promise<CawpileRating | null> {
    const [row] = await this.db
      .select(cawpileSelection(userBookRatings))
      .from(userBookRatings)
      .where(and(eq(userBookRatings.bookId, bookId), eq(userBookRatings.userId, userId)))
      .limit(1);
    return row ? cawpileFromColumns(row) : null;
  }

  async findCollectionsByBookId(bookId: number, userId: number): Promise<{ id: number; name: string }[]> {
    return this.db
      .select({ id: collections.id, name: collections.name })
      .from(collectionBooks)
      .innerJoin(collections, and(eq(collections.id, collectionBooks.collectionId), eq(collections.userId, userId)))
      .where(eq(collectionBooks.bookId, bookId))
      .orderBy(collections.name);
  }

  async findReadAloudSyncMode(userId: number, bookId: number): Promise<'auto' | 'disabled'> {
    const [row] = await this.db
      .select({ mode: userBookReadAloudSyncSettings.mode })
      .from(userBookReadAloudSyncSettings)
      .where(and(eq(userBookReadAloudSyncSettings.userId, userId), eq(userBookReadAloudSyncSettings.bookId, bookId)))
      .limit(1);
    return row?.mode ?? 'auto';
  }

  async upsertReadAloudSyncMode(userId: number, bookId: number, mode: 'auto' | 'disabled'): Promise<void> {
    await this.db
      .insert(userBookReadAloudSyncSettings)
      .values({ userId, bookId, mode, updatedAt: new Date() })
      .onConflictDoUpdate({
        target: [userBookReadAloudSyncSettings.userId, userBookReadAloudSyncSettings.bookId],
        set: { mode, updatedAt: new Date() },
      });
  }

  async recordFileHashHistory(fileId: number, hash: string): Promise<void> {
    await this.db.transaction((tx) => recordBookFileHashHistory(tx, fileId, hash, 'kobo_download'));
  }

  async upsertKoreaderBookHashLink(userId: number, hash: string, bookFileId: number): Promise<void> {
    const now = new Date();
    await this.db
      .insert(koreaderBookHashLinks)
      .values({ userId, hash, bookFileId, updatedAt: now })
      .onConflictDoUpdate({
        target: [koreaderBookHashLinks.userId, koreaderBookHashLinks.hash],
        set: { bookFileId, updatedAt: now },
      });
  }

  async findLibraryIdByBookId(bookId: number): Promise<number | null> {
    const [row] = await this.db.select({ libraryId: books.libraryId }).from(books).where(eq(books.id, bookId)).limit(1);
    return row?.libraryId ?? null;
  }

  async checkBookPassesContentFilters(bookId: number, contentFilters: ContentFilterRules): Promise<boolean> {
    const filterClauses = buildContentFilterClauses(contentFilters, this.db);
    if (filterClauses.length === 0) return true;

    const [row] = await this.db
      .select({ id: books.id })
      .from(books)
      .where(and(eq(books.id, bookId), ...filterClauses))
      .limit(1);
    return !!row;
  }

  async findFileById(fileId: number) {
    const [file] = await this.db
      .select({
        id: bookFiles.id,
        absolutePath: bookFiles.absolutePath,
        relPath: bookFiles.relPath,
        format: bookFiles.format,
        role: bookFiles.role,
        bookId: bookFiles.bookId,
        libraryId: books.libraryId,
        readOnly: libraries.readOnly,
        libraryFolderPath: libraryFolders.path,
        fileHash: bookFiles.fileHash,
        updatedAt: bookFiles.updatedAt,
        sizeBytes: bookFiles.sizeBytes,
        durationSeconds: bookFiles.durationSeconds,
        mediaOverlayAvailable: bookFiles.mediaOverlayAvailable,
        mediaOverlayDurationSeconds: bookFiles.mediaOverlayDurationSeconds,
      })
      .from(bookFiles)
      .innerJoin(books, eq(books.id, bookFiles.bookId))
      .innerJoin(libraries, eq(libraries.id, books.libraryId))
      .innerJoin(libraryFolders, eq(libraryFolders.id, bookFiles.libraryFolderId))
      .where(eq(bookFiles.id, fileId))
      .limit(1);
    return file ?? null;
  }

  async deleteBookFile(fileId: number): Promise<void> {
    await this.db.transaction((tx) => deleteBookFilesWithHashInvalidation(tx, eq(bookFiles.id, fileId), { keepReadingSessions: true }));
  }

  async updateBookFile(
    fileId: number,
    data: {
      format?: string | null;
      role?: string;
      absolutePath?: string;
      relPath?: string | null;
      sizeBytes?: number;
      mediaOverlayAvailable?: boolean;
      mediaOverlayDurationSeconds?: number | null;
      mediaOverlayCheckedAt?: Date | null;
    },
  ): Promise<void> {
    await this.db
      .update(bookFiles)
      .set({ ...data, updatedAt: new Date() })
      .where(eq(bookFiles.id, fileId));
  }

  async isFilePathTaken(absolutePath: string): Promise<boolean> {
    const [row] = await this.db.select({ id: bookFiles.id }).from(bookFiles).where(eq(bookFiles.absolutePath, absolutePath)).limit(1);
    return row !== undefined;
  }

  async findBookIdAtFolderPath(libraryId: number, folderPath: string): Promise<number | null> {
    const [row] = await this.db
      .select({ id: books.id })
      .from(books)
      .where(and(eq(books.libraryId, libraryId), eq(books.folderPath, folderPath)))
      .limit(1);
    return row?.id ?? null;
  }

  /** Moves a file row to a new path and, when `bookKey` is given, re-keys its book in the same transaction. */
  async moveBookFilePath(
    fileId: number,
    path: { absolutePath: string; relPath: string | null },
    bookKey: { bookId: number; folderPath: string } | null,
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx
        .update(bookFiles)
        .set({ absolutePath: path.absolutePath, relPath: path.relPath, updatedAt: new Date() })
        .where(eq(bookFiles.id, fileId));
      if (bookKey) {
        await tx.update(books).set({ folderPath: bookKey.folderPath }).where(eq(books.id, bookKey.bookId));
      }
    });
  }

  async findAudioTimeline(fileId: number): Promise<BookFileAudioTimelineRow | null> {
    const [row] = await this.db.select().from(bookFileAudioTimelines).where(eq(bookFileAudioTimelines.fileId, fileId)).limit(1);
    return row ?? null;
  }

  findMediaOverlayRecheckCandidates(before: Date, afterId: number, limit: number) {
    return this.db
      .select({
        id: bookFiles.id,
        absolutePath: bookFiles.absolutePath,
        rootPath: libraryFolders.path,
        updatedAt: sql<string>`${bookFiles.updatedAt}::text`,
      })
      .from(bookFiles)
      .innerJoin(libraryFolders, eq(bookFiles.libraryFolderId, libraryFolders.id))
      .where(
        and(
          gt(bookFiles.id, afterId),
          eq(bookFiles.format, 'epub'),
          eq(bookFiles.mediaOverlayAvailable, true),
          or(isNull(bookFiles.mediaOverlayCheckedAt), lt(bookFiles.mediaOverlayCheckedAt, before)),
        ),
      )
      .orderBy(asc(bookFiles.id))
      .limit(limit);
  }

  async recordMediaOverlayRecheck(
    file: { id: number; absolutePath: string; updatedAt: string },
    before: Date,
    result: { available: boolean; durationSeconds: number | null; incompleteAudio: boolean },
  ): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const [updated] = await tx
        .update(bookFiles)
        .set({
          mediaOverlayAvailable: result.available,
          mediaOverlayDurationSeconds: result.durationSeconds,
          mediaOverlayCheckedAt: new Date(),
          updatedAt: sql`case
            when ${bookFiles.mediaOverlayAvailable} = ${result.available}
              and ${bookFiles.mediaOverlayDurationSeconds} is not distinct from ${result.durationSeconds}
            then ${bookFiles.updatedAt} else now() end`,
        })
        .where(
          and(
            eq(bookFiles.id, file.id),
            eq(bookFiles.absolutePath, file.absolutePath),
            sql`${bookFiles.updatedAt} = ${file.updatedAt}::timestamptz`,
            eq(bookFiles.mediaOverlayAvailable, true),
            or(isNull(bookFiles.mediaOverlayCheckedAt), lt(bookFiles.mediaOverlayCheckedAt, before)),
          ),
        )
        .returning({ id: bookFiles.id });
      if (updated && result.incompleteAudio) await tx.delete(bookFileAudioTimelines).where(eq(bookFileAudioTimelines.fileId, file.id));
      return updated !== undefined;
    });
  }

  async saveAudioTimeline(row: NewBookFileAudioTimelineRow): Promise<void> {
    const measuredAt = new Date();
    await this.db
      .insert(bookFileAudioTimelines)
      .values({ ...row, measuredAt })
      .onConflictDoUpdate({
        target: bookFileAudioTimelines.fileId,
        set: { sizeBytes: row.sizeBytes, mtimeMs: row.mtimeMs, totalSeconds: row.totalSeconds ?? null, measuredAt },
      });
  }

  async updateBookPrimaryFile(bookId: number, primaryFileId: number | null): Promise<void> {
    await this.db.update(books).set({ primaryFileId, updatedAt: new Date() }).where(eq(books.id, bookId));
  }

  async findFilesForBook(bookId: number) {
    return this.db
      .select({
        id: bookFiles.id,
        role: bookFiles.role,
        format: bookFiles.format,
        sizeBytes: bookFiles.sizeBytes,
        mediaOverlayAvailable: bookFiles.mediaOverlayAvailable,
      })
      .from(bookFiles)
      .where(eq(bookFiles.bookId, bookId));
  }

  async findReadAloudAudioSource(bookId: number, fileId: number) {
    const jobs = schema.readAloudJobs;
    const [row] = await this.db
      .select({ id: jobs.id, input: jobs.input, map: jobs.audioSourceMap })
      .from(jobs)
      .where(and(eq(jobs.bookId, bookId), eq(jobs.outputFileId, fileId), inArray(jobs.status, ['completed', 'completed_with_warnings'])))
      .orderBy(desc(jobs.completedAt), desc(jobs.id))
      .limit(1);
    return row ?? null;
  }

  async findRewrittenHashes(fileIds: readonly number[]): Promise<Map<number, Set<string>>> {
    return findRewrittenFileHashes(this.db, fileIds);
  }

  async findAudioEbookProgressSyncFiles(bookId: number) {
    const [book] = await this.db.select({ primaryFileId: books.primaryFileId }).from(books).where(eq(books.id, bookId)).limit(1);
    if (!book) return null;

    const files = await this.db
      .select({
        id: bookFiles.id,
        absolutePath: bookFiles.absolutePath,
        format: bookFiles.format,
        role: bookFiles.role,
        sortOrder: bookFiles.sortOrder,
        fileHash: bookFiles.fileHash,
        durationSeconds: bookFiles.durationSeconds,
        mediaOverlayAvailable: bookFiles.mediaOverlayAvailable,
        mediaOverlayDurationSeconds: bookFiles.mediaOverlayDurationSeconds,
        mediaOverlayCheckedAt: bookFiles.mediaOverlayCheckedAt,
      })
      .from(bookFiles)
      .where(eq(bookFiles.bookId, bookId))
      .orderBy(asc(bookFiles.sortOrder), asc(bookFiles.id));

    return { primaryFileId: book.primaryFileId, files };
  }

  async findBookBase(bookId: number) {
    const [row] = await this.db.select().from(books).where(eq(books.id, bookId)).limit(1);
    return row ?? null;
  }

  async findProgress(userId: number, fileId: number) {
    const [row] = await this.db
      .select()
      .from(readingProgress)
      .where(and(eq(readingProgress.bookFileId, fileId), eq(readingProgress.userId, userId)))
      .limit(1);
    return row ?? null;
  }

  async findProgressByBook(userId: number, bookId: number) {
    return this.db
      .select({
        fileId: bookFiles.id,
        cfi: readingProgress.cfi,
        pageNumber: readingProgress.pageNumber,
        positionSeconds: readingProgress.positionSeconds,
        mediaOverlayFragment: readingProgress.mediaOverlayFragment,
        mediaOverlaySectionIndex: readingProgress.mediaOverlaySectionIndex,
        percentage: readingProgress.percentage,
        koboLocationSource: readingProgress.koboLocationSource,
        koboLocationType: readingProgress.koboLocationType,
        koboLocationValue: readingProgress.koboLocationValue,
        koboContentSourceProgressPercent: readingProgress.koboContentSourceProgressPercent,
        koreaderProgress: readingProgress.koreaderProgress,
        narrationPercentage: readingProgress.narrationPercentage,
        narrationUpdatedAt: readingProgress.narrationUpdatedAt,
        textUpdatedAt: readingProgress.textUpdatedAt,
        updatedAt: readingProgress.updatedAt,
        lastReadAt: readingProgress.lastReadAt,
      })
      .from(bookFiles)
      .leftJoin(readingProgress, and(eq(readingProgress.bookFileId, bookFiles.id), eq(readingProgress.userId, userId)))
      .where(eq(bookFiles.bookId, bookId))
      .orderBy(asc(bookFiles.sortOrder), asc(bookFiles.id));
  }

  async findProgressByBooks(userId: number, bookIds: number[]) {
    if (bookIds.length === 0) return [];
    return this.db
      .select({
        bookId: bookFiles.bookId,
        fileId: bookFiles.id,
        percentage: readingProgress.percentage,
        koreaderProgress: readingProgress.koreaderProgress,
        updatedAt: readingProgress.updatedAt,
        lastReadAt: readingProgress.lastReadAt,
      })
      .from(bookFiles)
      .innerJoin(readingProgress, and(eq(readingProgress.bookFileId, bookFiles.id), eq(readingProgress.userId, userId)))
      .where(inArray(bookFiles.bookId, bookIds));
  }

  async findAudioProgress(userId: number, bookId: number) {
    const [row] = await this.db
      .select()
      .from(audiobookProgress)
      .where(and(eq(audiobookProgress.userId, userId), eq(audiobookProgress.bookId, bookId)))
      .limit(1);
    return row ?? null;
  }

  async upsertAudioProgress(
    userId: number,
    bookId: number,
    currentFileId: number,
    positionSeconds: number,
    percentage: number,
    sourceUpdatedAt = new Date(),
  ) {
    const now = new Date();
    const [row] = await this.db
      .insert(audiobookProgress)
      .values({
        userId,
        bookId,
        currentFileId,
        positionSeconds,
        percentage,
        capturedAt: sourceUpdatedAt,
        operationId: null,
        manifestRevision: null,
        clientKind: null,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [audiobookProgress.userId, audiobookProgress.bookId],
        set: {
          currentFileId,
          positionSeconds,
          percentage,
          revision: sql`${audiobookProgress.revision} + 1`,
          capturedAt: sourceUpdatedAt,
          operationId: null,
          manifestRevision: null,
          clientKind: null,
          updatedAt: now,
        },
        setWhere: lte(audiobookProgress.capturedAt, sourceUpdatedAt),
      })
      .returning();
    return row;
  }

  async findKoboReadingState(userId: number, bookId: number) {
    const [row] = await this.db
      .select({
        createdAtKobo: koboReadingStates.createdAtKobo,
        lastModifiedKobo: koboReadingStates.lastModifiedKobo,
        priorityTimestamp: koboReadingStates.priorityTimestamp,
        currentBookmark: koboReadingStates.currentBookmark,
        statistics: koboReadingStates.statistics,
        statusInfo: koboReadingStates.statusInfo,
        updatedAt: koboReadingStates.updatedAt,
      })
      .from(koboReadingStates)
      .where(and(eq(koboReadingStates.userId, userId), eq(koboReadingStates.bookId, bookId)))
      .limit(1);
    return row ?? null;
  }

  async findKoboSnapshotStates(userId: number, bookId: number) {
    return this.db
      .select({
        deviceId: koboDevices.id,
        deviceName: koboDevices.name,
        snapshotId: koboLibrarySnapshots.id,
        snapshotUpdatedAt: koboLibrarySnapshots.updatedAt,
        synced: koboSnapshotBooks.synced,
        pendingDelete: koboSnapshotBooks.pendingDelete,
        isNew: koboSnapshotBooks.isNew,
        removedByDevice: koboSnapshotBooks.removedByDevice,
        fileHash: koboSnapshotBooks.fileHash,
        metadataHash: koboSnapshotBooks.metadataHash,
      })
      .from(koboLibrarySnapshots)
      .innerJoin(koboDevices, and(eq(koboDevices.id, koboLibrarySnapshots.deviceId), eq(koboDevices.userId, userId)))
      .leftJoin(koboSnapshotBooks, and(eq(koboSnapshotBooks.snapshotId, koboLibrarySnapshots.id), eq(koboSnapshotBooks.bookId, bookId)))
      .where(eq(koboLibrarySnapshots.userId, userId))
      .orderBy(asc(koboDevices.createdAt), asc(koboDevices.id));
  }

  async findKoboSyncCollectionNamesForBook(userId: number, bookId: number): Promise<string[]> {
    const rows = await this.db
      .select({ name: collections.name })
      .from(collectionBooks)
      .innerJoin(collections, and(eq(collections.id, collectionBooks.collectionId), eq(collections.userId, userId), eq(collections.syncToKobo, true)))
      .where(eq(collectionBooks.bookId, bookId));
    return rows.map((r) => r.name);
  }

  async searchAcrossLibraries(libraryIds: number[], q: string, limit: number, contentFilters?: ContentFilterRules, titleOrder?: TitleOrderMode) {
    if (libraryIds.length === 0) return [];

    const pattern = '%' + q + '%';

    const matchedAuthors = this.db
      .selectDistinct({ bookId: bookAuthors.bookId })
      .from(bookAuthors)
      .innerJoin(authors, eq(authors.id, bookAuthors.authorId))
      .where(accentInsensitiveIlike(authors.name, pattern))
      .as('matched_authors');

    const matchedSeries = this.db
      .selectDistinct({ bookId: bookSeriesMemberships.bookId })
      .from(bookSeriesMemberships)
      .innerJoin(bookSeries, eq(bookSeries.id, bookSeriesMemberships.seriesId))
      .where(accentInsensitiveIlike(bookSeries.name, pattern))
      .as('matched_series');

    const contentFilterClauses = contentFilters ? buildContentFilterClauses(contentFilters, this.db) : [];

    const rows = await this.db
      .select({
        id: books.id,
        title: bookMetadata.title,
        seriesId: bookMetadata.seriesId,
        seriesName: bookMetadata.seriesName,
        libraryId: books.libraryId,
        libraryName: libraries.name,
        updatedAt: books.updatedAt,
      })
      .from(books)
      .leftJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .innerJoin(libraries, eq(libraries.id, books.libraryId))
      .leftJoin(matchedAuthors, eq(matchedAuthors.bookId, books.id))
      .leftJoin(matchedSeries, eq(matchedSeries.bookId, books.id))
      .where(
        and(
          inArray(books.libraryId, libraryIds),
          ne(books.status, 'processing'),
          or(
            accentInsensitiveIlike(bookMetadata.title, pattern),
            accentInsensitiveIlike(bookMetadata.subtitle, pattern),
            accentInsensitiveIlike(bookMetadata.seriesName, pattern),
            isNotNull(matchedAuthors.bookId),
            isNotNull(matchedSeries.bookId),
          ),
          ...contentFilterClauses,
        ),
      )
      .orderBy(sql`${bookTitleKey(titleOrder)} ${sql.raw(KEY_COLLATION)} ASC NULLS LAST`, asc(books.id))
      .limit(limit);

    const bookIds = rows.map((r) => r.id);

    const authorRows =
      bookIds.length > 0
        ? await this.db
            .select({ bookId: bookAuthors.bookId, name: authors.name })
            .from(bookAuthors)
            .innerJoin(authors, eq(authors.id, bookAuthors.authorId))
            .where(inArray(bookAuthors.bookId, bookIds))
            .orderBy(bookAuthors.displayOrder)
        : [];

    const authorsByBook = new Map<number, string[]>();
    for (const row of authorRows) {
      const list = authorsByBook.get(row.bookId) ?? [];
      list.push(row.name);
      authorsByBook.set(row.bookId, list);
    }

    const formatRows =
      bookIds.length > 0
        ? await this.db
            .select({ bookId: bookFiles.bookId, format: bookFiles.format, mediaOverlayAvailable: bookFiles.mediaOverlayAvailable })
            .from(bookFiles)
            .where(and(inArray(bookFiles.bookId, bookIds), inArray(bookFiles.format, [...SUPPORTED_BOOK_FORMATS])))
        : [];

    const formatsByBook = new Map<number, string[]>();
    const hasReadAlongByBook = new Map<number, boolean>();
    for (const row of formatRows) {
      if (row.format) {
        const list = formatsByBook.get(row.bookId) ?? [];
        if (!list.includes(row.format)) list.push(row.format);
        formatsByBook.set(row.bookId, list);
      }
      if (row.mediaOverlayAvailable) hasReadAlongByBook.set(row.bookId, true);
    }

    return rows.map((r) => {
      const hasReadAlong = hasReadAlongByBook.get(r.id) === true;
      return {
        id: r.id,
        title: r.title,
        seriesName: r.seriesName,
        authors: authorsByBook.get(r.id) ?? [],
        libraryId: r.libraryId,
        libraryName: r.libraryName,
        updatedAt: r.updatedAt?.toISOString() ?? null,
        formats: formatsByBook.get(r.id) ?? [],
        ...(hasReadAlong ? { hasReadAlong } : {}),
      };
    });
  }

  async countWhere(where: SQL | undefined): Promise<number> {
    const [{ total }] = await this.db
      .select({ total: count() })
      .from(books)
      .leftJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .where(this.visibleWhere(where));
    return Number(total);
  }

  /** Books matching `where`, and how many works they are once linked editions count as one. */
  async countBooksAndWorks(where: SQL | undefined): Promise<{ bookCount: number; workCount: number }> {
    const [counts] = await this.db
      .select({ bookCount: sql<number>`count(*)::int`, workCount: workCountSql })
      .from(books)
      .leftJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .leftJoin(bookLinks, eq(bookLinks.bookId, books.id))
      .where(this.visibleWhere(where));
    return counts!;
  }

  /**
   * Books matching `where` per file format, counting a book under every format it holds a file in,
   * the way the `format` filter matches. The joined files are aliased so a `format` rule's correlated
   * `book_files` subquery inside `where` visibly binds to its own rows, never to this join.
   */
  async countFormatFacets<F extends string>(
    where: SQL | undefined,
    formats: readonly F[],
  ): Promise<Array<{ format: F; count: number; workCount: number }>> {
    if (formats.length === 0) return [];
    const result = await this.db.execute<{ format: F; count: string | number; work_count: number }>(sql`
      SELECT facet_key.format AS format, count(DISTINCT ${books.id}) AS count, ${workCountSql} AS work_count
      FROM ${books}
      LEFT JOIN ${bookMetadata} ON ${bookMetadata.bookId} = ${books.id}
      LEFT JOIN ${bookLinks} ON ${bookLinks.bookId} = ${books.id}
      INNER JOIN ${bookFiles} AS facet_file ON facet_file.book_id = ${books.id}
      CROSS JOIN LATERAL (
        SELECT facet_file.format AS format
        UNION ALL
        SELECT ${READ_ALONG_FORMAT_PRIORITY}
        WHERE facet_file.format = 'epub' AND facet_file.media_overlay_available = true
        UNION ALL
        SELECT ${PLAIN_EPUB_FILTER_FORMAT}
        WHERE facet_file.format = 'epub' AND facet_file.media_overlay_available = false
      ) AS facet_key
      WHERE ${this.visibleWhere(where)}
        AND facet_key.format IN (${sql.join(
          formats.map((format) => sql`${format}`),
          sql`, `,
        )})
      GROUP BY facet_key.format
    `);
    return result.rows.map((row) => ({ format: row.format, count: Number(row.count), workCount: Number(row.work_count) }));
  }

  async findLibraryIdsByBookIds(bookIds: number[], contentFilters?: ContentFilterRules): Promise<{ id: number; libraryId: number }[]> {
    if (bookIds.length === 0) return [];
    const filterClauses = contentFilters ? buildContentFilterClauses(contentFilters, this.db) : [];
    return this.db
      .select({ id: books.id, libraryId: books.libraryId })
      .from(books)
      .where(and(inArray(books.id, bookIds), ...filterClauses));
  }

  async findDeletionFiles(bookIds: number[]) {
    if (!bookIds.length) return [];
    return this.db
      .select({
        absolutePath: bookFiles.absolutePath,
        libraryId: libraries.id,
        readOnly: sql<boolean>`${libraries.readOnly} OR ${books.libraryId} <> ${libraryFolders.libraryId}`,
      })
      .from(bookFiles)
      .innerJoin(books, eq(books.id, bookFiles.bookId))
      .innerJoin(libraryFolders, eq(libraryFolders.id, bookFiles.libraryFolderId))
      .innerJoin(libraries, eq(libraries.id, libraryFolders.libraryId))
      .where(inArray(bookFiles.bookId, bookIds));
  }

  findDeletionAuditBooksByIds(bookIds: number[]): Promise<{ id: number; title: string | null }[]> {
    return this.findTitlesByIds(bookIds);
  }

  findTitlesByIds(bookIds: number[], scope?: SQL): Promise<{ id: number; title: string | null }[]> {
    if (bookIds.length === 0) return Promise.resolve([]);
    return this.db
      .select({ id: books.id, title: bookMetadata.title })
      .from(books)
      .leftJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .where(and(inArray(books.id, bookIds), scope));
  }

  async findRecommendationTitlesByBookIds(bookIds: number[]): Promise<UnscopedBookRecommendation[]> {
    if (bookIds.length === 0) return [];

    const [rows, authorRows] = await Promise.all([
      this.db
        .select({
          id: books.id,
          title: bookMetadata.title,
          coverAspectRatio: libraries.coverAspectRatio,
          updatedAt: books.updatedAt,
          coverSource: bookMetadata.coverSource,
          primaryFormat: bookFiles.format,
          ...magazineIssueColumns,
        })
        .from(books)
        .innerJoin(libraries, eq(libraries.id, books.libraryId))
        .leftJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
        .leftJoin(bookSeries, eq(bookSeries.id, bookMetadata.seriesId))
        .leftJoin(bookFiles, eq(bookFiles.id, books.primaryFileId))
        .where(inArray(books.id, bookIds)),
      this.db
        .select({ bookId: bookAuthors.bookId, name: authors.name })
        .from(bookAuthors)
        .innerJoin(authors, eq(authors.id, bookAuthors.authorId))
        .where(inArray(bookAuthors.bookId, bookIds)),
    ]);

    const authorsByBook = new Map<number, string[]>();
    for (const row of authorRows) {
      const names = authorsByBook.get(row.bookId) ?? [];
      names.push(row.name);
      authorsByBook.set(row.bookId, names);
    }

    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      coverAspectRatio: normalizeCoverAspectRatio(r.coverAspectRatio),
      updatedAt: r.updatedAt?.toISOString() ?? null,
      hasCover: r.coverSource !== null,
      authors: authorsByBook.get(r.id) ?? [],
      isAudiobook: r.primaryFormat != null ? isAudioFormat(r.primaryFormat) : false,
      isComic: r.primaryFormat != null ? isComicFormat(r.primaryFormat) : false,
      ...magazineIssue(r),
    }));
  }

  async findPatternMetadataByBookIds(bookIds: number[]): Promise<PatternMetadataRow[]> {
    if (bookIds.length === 0) return [];

    const [metaRows, authorRows, narratorRows] = await Promise.all([
      this.db
        .select({
          bookId: books.id,
          libraryName: libraries.name,
          title: bookMetadata.title,
          subtitle: bookMetadata.subtitle,
          publisher: bookMetadata.publisher,
          publishedDate: bookMetadata.publishedDate,
          publishedYear: bookMetadata.publishedYear,
          originalPublishedYear: bookMetadata.originalPublishedYear,
          seriesMemberships: patternSeriesMemberships,
          language: bookMetadata.language,
          seriesId: bookMetadata.seriesId,
          seriesName: bookMetadata.seriesName,
          seriesIndex: bookMetadata.seriesIndex,
          isbn13: bookMetadata.isbn13,
        })
        .from(books)
        .innerJoin(libraries, eq(libraries.id, books.libraryId))
        .leftJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
        .where(inArray(books.id, bookIds)),
      this.db
        .select({ bookId: bookAuthors.bookId, name: authors.name })
        .from(bookAuthors)
        .innerJoin(authors, eq(authors.id, bookAuthors.authorId))
        .where(inArray(bookAuthors.bookId, bookIds))
        .orderBy(bookAuthors.displayOrder),
      this.db
        .select({ bookId: bookNarrators.bookId, name: narrators.name })
        .from(bookNarrators)
        .innerJoin(narrators, eq(narrators.id, bookNarrators.narratorId))
        .where(inArray(bookNarrators.bookId, bookIds))
        .orderBy(bookNarrators.displayOrder),
    ]);

    const groupByBookId = (rows: { bookId: number; name: string }[]): Map<number, string[]> => {
      const byBookId = new Map<number, string[]>();
      for (const row of rows) {
        const list = byBookId.get(row.bookId) ?? [];
        list.push(row.name);
        byBookId.set(row.bookId, list);
      }
      return byBookId;
    };

    const authorsByBookId = groupByBookId(authorRows);
    const narratorsByBookId = groupByBookId(narratorRows);

    return metaRows.map((row) => ({
      ...row,
      authors: authorsByBookId.get(row.bookId) ?? [],
      narrators: narratorsByBookId.get(row.bookId) ?? [],
    }));
  }

  async findAllIds(): Promise<number[]> {
    const rows = await this.db.select({ id: books.id }).from(books);
    return rows.map((r) => r.id);
  }

  /** With `collapseLinkedForUserId`, linked editions count as the one their folded card shows to that user. */
  async findIdsByWhere(where: SQL | undefined, opts: { collapseLinkedForUserId?: number } = {}): Promise<number[]> {
    if (opts.collapseLinkedForUserId !== undefined) {
      const link = this.linkCollapseParts(this.visibleWhere(where), true, opts.collapseLinkedForUserId);
      const result = await this.db.execute<{ id: number }>(sql`
        WITH ${link.prefixCte}
        picked AS (
          SELECT books.id FROM books LEFT JOIN book_metadata ON book_metadata.book_id = books.id WHERE ${link.where}
        )
        SELECT id FROM picked
      `);
      return result.rows.map((row) => Number(row.id));
    }
    const rows = await this.db
      .select({ id: books.id })
      .from(books)
      .leftJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .where(this.visibleWhere(where));
    return rows.map((r) => r.id);
  }

  async findDistinctLibraryIdsByWhere(where: SQL | undefined): Promise<number[]> {
    const rows = await this.db
      .selectDistinct({ libraryId: books.libraryId })
      .from(books)
      .leftJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .where(this.visibleWhere(where));
    return rows.map((r) => r.libraryId);
  }

  async findPrimaryFile(bookId: number): Promise<{ absolutePath: string; format: string | null } | null> {
    const [row] = await this.db
      .select({ absolutePath: bookFiles.absolutePath, format: bookFiles.format })
      .from(books)
      .innerJoin(bookFiles, eq(bookFiles.id, books.primaryFileId))
      .where(eq(books.id, bookId))
      .limit(1);
    return row ?? null;
  }

  async findPrimaryFilesByBookIds(
    bookIds: number[],
  ): Promise<{ bookId: number; absolutePath: string; format: string | null; sizeBytes: number | null; mediaOverlayAvailable: boolean }[]> {
    if (bookIds.length === 0) return [];
    return this.db
      .select({
        bookId: books.id,
        absolutePath: bookFiles.absolutePath,
        format: bookFiles.format,
        sizeBytes: bookFiles.sizeBytes,
        mediaOverlayAvailable: bookFiles.mediaOverlayAvailable,
      })
      .from(books)
      .innerJoin(bookFiles, eq(bookFiles.id, books.primaryFileId))
      .where(inArray(books.id, bookIds))
      .orderBy(asc(books.id));
  }

  async findPrimaryReaderFilesByBookIds(bookIds: number[]): Promise<
    {
      id: number;
      bookId: number;
      absolutePath: string;
      format: string | null;
      fileHash: string | null;
      sizeBytes: number | null;
      mediaOverlayAvailable: boolean;
    }[]
  > {
    if (bookIds.length === 0) return [];
    return this.db
      .select({
        id: bookFiles.id,
        bookId: books.id,
        absolutePath: bookFiles.absolutePath,
        format: bookFiles.format,
        fileHash: bookFiles.fileHash,
        mediaOverlayAvailable: bookFiles.mediaOverlayAvailable,
        sizeBytes: bookFiles.sizeBytes,
      })
      .from(books)
      .innerJoin(bookFiles, eq(bookFiles.id, books.primaryFileId))
      .where(inArray(books.id, bookIds))
      .orderBy(asc(books.id));
  }

  async findAllFilesByBookIds(bookIds: number[]): Promise<
    {
      bookId: number;
      absolutePath: string;
      format: string | null;
      sizeBytes: number | null;
      sortOrder: number | null;
      mediaOverlayAvailable: boolean;
    }[]
  > {
    if (bookIds.length === 0) return [];
    return this.db
      .select({
        bookId: bookFiles.bookId,
        absolutePath: bookFiles.absolutePath,
        format: bookFiles.format,
        sizeBytes: bookFiles.sizeBytes,
        sortOrder: bookFiles.sortOrder,
        mediaOverlayAvailable: bookFiles.mediaOverlayAvailable,
      })
      .from(bookFiles)
      .where(inArray(bookFiles.bookId, bookIds))
      .orderBy(asc(bookFiles.bookId), asc(bookFiles.sortOrder), asc(bookFiles.id));
  }

  async findCoverSourceFilesByBookIds(bookIds: number[]): Promise<
    {
      id: number;
      bookId: number;
      absolutePath: string;
      format: string | null;
      role: string;
      sizeBytes: number | null;
      mediaOverlayAvailable: boolean;
      formatPriority: string[];
    }[]
  > {
    if (bookIds.length === 0) return [];
    return this.db
      .select({
        id: bookFiles.id,
        bookId: bookFiles.bookId,
        absolutePath: bookFiles.absolutePath,
        format: bookFiles.format,
        role: bookFiles.role,
        sizeBytes: bookFiles.sizeBytes,
        mediaOverlayAvailable: bookFiles.mediaOverlayAvailable,
        formatPriority: libraries.formatPriority,
      })
      .from(bookFiles)
      .innerJoin(books, eq(books.id, bookFiles.bookId))
      .innerJoin(libraries, eq(libraries.id, books.libraryId))
      .where(inArray(bookFiles.bookId, bookIds))
      .orderBy(asc(bookFiles.bookId), asc(bookFiles.sortOrder), asc(bookFiles.id));
  }

  async deleteByIds(bookIds: number[]): Promise<void> {
    await this.db.transaction((tx) => deleteBooksWithHashInvalidation(tx, inArray(books.id, bookIds), { keepFinishedReads: true }));
  }

  /**
   * Returns the ids it deleted. With `onlyMissing`, a book a scan restored after the caller checked it
   * is kept: the status is read under the same row lock as the delete.
   */
  async deleteByIdsAndInvalidateScanState(bookIds: number[], options: { onlyMissing?: boolean } = {}): Promise<number[]> {
    const uniqueBookIds = [...new Set(bookIds)].sort((a, b) => a - b);
    if (uniqueBookIds.length === 0) return [];

    return this.db.transaction(async (tx) => {
      const rows = await tx
        .select({ id: books.id, libraryFolderId: books.libraryFolderId, folderPath: books.folderPath })
        .from(books)
        .where(options.onlyMissing ? and(inArray(books.id, uniqueBookIds), eq(books.status, 'missing')) : inArray(books.id, uniqueBookIds))
        .orderBy(asc(books.id))
        .for('update');
      if (rows.length === 0) return [];

      const libraryFolderIds = [...new Set(rows.map((row) => row.libraryFolderId))].sort((a, b) => a - b);
      await tx
        .select({ id: libraryFolders.id })
        .from(libraryFolders)
        .where(inArray(libraryFolders.id, libraryFolderIds))
        .orderBy(asc(libraryFolders.id))
        .for('update');

      await tx
        .update(libraryFolders)
        .set({ scanStateVersion: sql`${libraryFolders.scanStateVersion} + 1` })
        .where(inArray(libraryFolders.id, libraryFolderIds));

      const pathsByLibraryFolder = new Map<number, Set<string>>();
      for (const row of rows) {
        let paths = pathsByLibraryFolder.get(row.libraryFolderId);
        if (!paths) {
          paths = new Set<string>();
          pathsByLibraryFolder.set(row.libraryFolderId, paths);
        }
        for (const path of scanStateInvalidationPaths(row.folderPath)) paths.add(path);
      }

      const chunkSize = 500;
      for (const [libraryFolderId, paths] of pathsByLibraryFolder) {
        const pathList = [...paths];
        for (let offset = 0; offset < pathList.length; offset += chunkSize) {
          await tx
            .delete(schema.libraryDirScanState)
            .where(
              and(
                eq(schema.libraryDirScanState.libraryFolderId, libraryFolderId),
                inArray(schema.libraryDirScanState.dirPath, pathList.slice(offset, offset + chunkSize)),
              ),
            );
        }
      }

      const deletedIds = rows.map((row) => row.id);
      await deleteBooksWithHashInvalidation(tx, inArray(books.id, deletedIds), { keepFinishedReads: true });
      return deletedIds;
    });
  }

  /**
   * A book's rating is its latest completed read's, so that read takes the same stars. A CAWPILE
   * rating travels with the stars it set; without one, the scores already stored stay.
   */
  async bulkSetRating(bookIds: number[], rating: number | null, userId: number, cawpile?: CawpileInput): Promise<void> {
    if (bookIds.length === 0) return;

    const updatedAt = new Date();
    const stars = ratingColumns(rating);
    const columns = cawpile ? { ...stars, ...cawpileColumns(cawpile) } : stars;
    await this.db.transaction(async (tx) => {
      for (const ids of chunk(bookIds, 1000)) {
        await tx
          .insert(userBookRatings)
          .values(ids.map((bookId) => ({ userId, bookId, ...columns, updatedAt })))
          .onConflictDoUpdate({
            target: [userBookRatings.userId, userBookRatings.bookId],
            set: { ...columns, updatedAt },
          });
        await tx.execute(sql`
          update ${schema.readingAttempts} set rating = ${stars.rating}, rating_exact = ${stars.ratingExact}${cawpile ? sql`, ${cawpileSetSql(cawpile)}` : sql``}
          where ${schema.readingAttempts.id} in (${this.latestCompletedReadIds(userId, ids)})
        `);
      }
    });
  }

  /** Removes the CAWPILE scores from each book and its latest completed read. Stars and `updated_at` stay. */
  async bulkClearCawpile(bookIds: number[], userId: number): Promise<void> {
    if (bookIds.length === 0) return;

    await this.db.transaction(async (tx) => {
      for (const ids of chunk(bookIds, 1000)) {
        await tx.execute(sql`
          update ${userBookRatings} set ${cawpileSetSql(null)}
          where ${userBookRatings.userId} = ${userId} and ${userBookRatings.bookId} in (${sql.join(
            ids.map((bookId) => sql`${bookId}`),
            sql`, `,
          )}) and ${userBookRatings.cawpileVariant} is not null
        `);
        await tx.execute(sql`
          update ${schema.readingAttempts} set ${cawpileSetSql(null)}
          where ${schema.readingAttempts.id} in (${this.latestCompletedReadIds(userId, ids)}) and ${schema.readingAttempts.cawpileVariant} is not null
        `);
      }
    });
  }

  /** The latest completed read of each book, the one whose rating is the book's. */
  private latestCompletedReadIds(userId: number, bookIds: number[]): SQL {
    return sql`
      select distinct on (ra.book_id) ra.id from ${schema.readingAttempts} ra
      where ra.user_id = ${userId} and ra.book_id in (${sql.join(
        bookIds.map((bookId) => sql`${bookId}`),
        sql`, `,
      )})
        and ra.outcome = 'completed' and ra.deleted_at is null
      order by ra.book_id, ra.ended_on desc nulls last, ra.id desc`;
  }

  async findTagsByBookIds(bookIds: number[], executor: MetadataReadExecutor = this.db): Promise<Map<number, string[]>> {
    if (bookIds.length === 0) return new Map();
    const rows = await executor
      .select({ bookId: bookTags.bookId, name: tags.name })
      .from(bookTags)
      .innerJoin(tags, eq(bookTags.tagId, tags.id))
      .where(inArray(bookTags.bookId, bookIds));
    const result = new Map<number, string[]>();
    for (const row of rows) {
      const existing = result.get(row.bookId) ?? [];
      existing.push(row.name);
      result.set(row.bookId, existing);
    }
    return result;
  }

  async findAuthorsByBookIds(bookIds: number[], executor: MetadataReadExecutor = this.db): Promise<Map<number, string[]>> {
    if (bookIds.length === 0) return new Map();
    const rows = await executor
      .select({ bookId: bookAuthors.bookId, name: authors.name })
      .from(bookAuthors)
      .innerJoin(authors, eq(bookAuthors.authorId, authors.id))
      .where(inArray(bookAuthors.bookId, bookIds))
      .orderBy(asc(bookAuthors.bookId), asc(bookAuthors.displayOrder));
    const result = new Map<number, string[]>();
    for (const row of rows) {
      const existing = result.get(row.bookId) ?? [];
      existing.push(row.name);
      result.set(row.bookId, existing);
    }
    return result;
  }

  async findGenresByBookIds(bookIds: number[], executor: MetadataReadExecutor = this.db): Promise<Map<number, string[]>> {
    if (bookIds.length === 0) return new Map();
    const rows = await executor
      .select({ bookId: bookGenres.bookId, name: genres.name })
      .from(bookGenres)
      .innerJoin(genres, eq(bookGenres.genreId, genres.id))
      .where(inArray(bookGenres.bookId, bookIds));
    const result = new Map<number, string[]>();
    for (const row of rows) {
      const existing = result.get(row.bookId) ?? [];
      existing.push(row.name);
      result.set(row.bookId, existing);
    }
    return result;
  }

  async findNarratorsByBookIds(bookIds: number[], executor: MetadataReadExecutor = this.db): Promise<Map<number, string[]>> {
    if (bookIds.length === 0) return new Map();
    const rows = await executor
      .select({ bookId: bookNarrators.bookId, name: narrators.name })
      .from(bookNarrators)
      .innerJoin(narrators, eq(bookNarrators.narratorId, narrators.id))
      .where(inArray(bookNarrators.bookId, bookIds))
      .orderBy(asc(bookNarrators.bookId), asc(bookNarrators.displayOrder));
    const result = new Map<number, string[]>();
    for (const row of rows) {
      const existing = result.get(row.bookId) ?? [];
      existing.push(row.name);
      result.set(row.bookId, existing);
    }
    return result;
  }

  async updateMetadataFields(
    bookId: number,
    fields: Partial<typeof bookMetadata.$inferInsert>,
    executor: MetadataUpdateExecutor = this.db,
  ): Promise<void> {
    if (executor === this.db && Object.prototype.hasOwnProperty.call(fields, 'chapters')) {
      return this.db.transaction((tx) => this.updateMetadataFields(bookId, fields, tx));
    }
    const shouldSyncSeries = touchesSeriesFields(fields);
    const sortInputsBefore = touchesSortInputs(fields) ? await captureSortInputs(executor, [bookId]) : undefined;
    const patch = await preserveOutgoingChapters(
      executor,
      bookId,
      (await this.seriesIdentity?.resolveMetadataPatch(withIssueDetails(fields), executor, { bookIds: [bookId] })) ?? fields,
      fields.chaptersSource !== 'manual',
    );
    await executor.update(bookMetadata).set(patch).where(eq(bookMetadata.bookId, bookId));
    if (sortInputsBefore) await refreshSortTitlesForBooks(executor, [bookId], sortInputsBefore);
    if (shouldSyncSeries) {
      await this.seriesMemberships?.syncPrimaryFromMetadata(bookId, executor);
    } else if (touchesPublishedDate(fields)) {
      await this.seriesMemberships?.syncOrderDates([bookId], executor);
    }
    await executor.update(books).set({ updatedAt: new Date() }).where(eq(books.id, bookId));
  }

  // Only fills a missing shared edition id - never overwrites a value already set by someone
  // else (via metadata edit/refresh) so a per-user sync pick can't silently change shared metadata.
  async setHardcoverEditionIdIfEmpty(bookId: number, hardcoverEditionId: string): Promise<boolean> {
    const [row] = await this.db
      .update(bookMetadata)
      .set({ hardcoverEditionId, updatedAt: new Date() })
      .where(and(eq(bookMetadata.bookId, bookId), isNull(bookMetadata.hardcoverEditionId)))
      .returning({ bookId: bookMetadata.bookId });
    return row != null;
  }

  async updateAddedAt(bookId: number, addedAt: Date): Promise<void> {
    await this.db.update(books).set({ addedAt, updatedAt: new Date() }).where(eq(books.id, bookId));
  }

  async replaceCommunityRatings(
    bookId: number,
    ratings: Array<{ provider: string; rating: number; ratingCount: number | null }>,
    executor: MetadataUpdateExecutor = this.db,
  ): Promise<void> {
    const now = new Date();
    await executor.delete(bookCommunityRatings).where(eq(bookCommunityRatings.bookId, bookId));
    if (ratings.length > 0) {
      await executor.insert(bookCommunityRatings).values(
        ratings.map((rating) => ({
          bookId,
          provider: rating.provider,
          rating: rating.rating,
          ratingCount: rating.ratingCount,
          updatedAt: now,
        })),
      );
    }
    await executor.update(books).set({ updatedAt: now }).where(eq(books.id, bookId));
  }

  async bulkUpdateMetadataFields(
    bookIds: number[],
    fields: Partial<typeof bookMetadata.$inferInsert>,
    executor: MetadataUpdateExecutor = this.db,
  ): Promise<void> {
    if (bookIds.length === 0) return;
    const shouldSyncSeries = touchesSeriesFields(fields);
    const sortInputsBefore = touchesSortInputs(fields) ? await captureSortInputs(executor, bookIds) : undefined;
    const patch = (await this.seriesIdentity?.resolveMetadataPatch(withIssueDetails(fields), executor, { bookIds })) ?? fields;
    await executor.update(bookMetadata).set(patch).where(inArray(bookMetadata.bookId, bookIds));
    if (sortInputsBefore) await refreshSortTitlesForBooks(executor, bookIds, sortInputsBefore);
    if (shouldSyncSeries) {
      await this.seriesMemberships?.syncPrimaryFromMetadataForBooks(bookIds, executor);
    } else if (touchesPublishedDate(fields)) {
      await this.seriesMemberships?.syncOrderDates(bookIds, executor);
    }
    await executor.update(books).set({ updatedAt: new Date() }).where(inArray(books.id, bookIds));
  }

  /** Sets a manual Sort Title, or with null or blank returns the book to an automatic one. */
  async setSortTitleOverride(bookId: number, value: string | null | undefined, executor: MetadataUpdateExecutor = this.db): Promise<void> {
    await setSortTitleOverride(executor, bookId, value);
  }

  /** For edits that change what a book lists (authors, genres, tags, narrators) without writing a metadata column. */
  async touchUpdatedAt(bookIds: readonly number[], executor: MetadataUpdateExecutor = this.db): Promise<void> {
    const uniqueIds = [...new Set(bookIds)];
    if (uniqueIds.length === 0) return;

    const updatedAt = new Date();
    for (const ids of chunk(uniqueIds, 1000)) {
      await executor.update(books).set({ updatedAt }).where(inArray(books.id, ids));
    }
  }

  async upsertProgress(
    userId: number,
    fileId: number,
    cfi: string | null,
    pageNumber: number | null,
    percentage: number,
    positionSeconds?: number | null,
    mediaOverlayFragment?: string | null,
    mediaOverlaySectionIndex?: number | null,
    koboLocationSource?: string | null,
    koboLocationType?: string | null,
    koboLocationValue?: string | null,
    koboContentSourceProgressPercent?: number | null,
    koreaderProgress?: string | null,
    /**
     * The narration position, when this write moved it. Kept apart from `percentage` and `cfi`,
     * which describe where the reader's eyes were: the two positions drift, and folding them
     * together let a read-along resume erase a page the reader had reached.
     */
    narration?: { percentage: number; updatedAt: Date } | null,
    /** Set when this write moved the text position, so clients can tell which one is fresher. */
    textUpdatedAt?: Date | null,
    editedAt?: Date,
    /** The client that moved the text position. Ignored on a row whose text position stays put. */
    savedFrom: string | null = null,
  ): Promise<boolean> {
    const now = new Date();
    const normalizedKoboLocationSource = this.normalizeKoboLocationPart(koboLocationSource);
    const normalizedKoboLocationType = this.normalizeKoboLocationPart(koboLocationType);
    const normalizedKoboLocationValue = this.normalizeKoboLocationPart(koboLocationValue);
    const normalizedKoboContentSourceProgressPercent = this.clampNullableProgressPercentage(koboContentSourceProgressPercent);
    const normalizedKoreaderProgress = this.normalizeKoreaderProgress(koreaderProgress);
    const narrationColumns = narration
      ? { narrationPercentage: this.clampProgressPercentage(narration.percentage), narrationUpdatedAt: narration.updatedAt }
      : {};
    const textColumns = textUpdatedAt ? { textUpdatedAt, savedFrom } : {};
    // A write that leaves out the narration marker keeps the one stored: a client that saves only
    // its text position used to erase the marker another client had left. An explicit null clears.
    const markerColumns = {
      ...(positionSeconds !== undefined ? { positionSeconds } : {}),
      ...(mediaOverlayFragment !== undefined ? { mediaOverlayFragment } : {}),
      ...(mediaOverlaySectionIndex !== undefined ? { mediaOverlaySectionIndex } : {}),
    };
    const positionStamp = narration ? readingProgress.narrationUpdatedAt : readingProgress.textUpdatedAt;
    const upsert = this.db
      .insert(readingProgress)
      .values({
        userId,
        bookFileId: fileId,
        cfi,
        pageNumber,
        percentage,
        positionSeconds: positionSeconds ?? null,
        mediaOverlayFragment: mediaOverlayFragment ?? null,
        mediaOverlaySectionIndex: mediaOverlaySectionIndex ?? null,
        koboLocationSource: normalizedKoboLocationSource,
        koboLocationType: normalizedKoboLocationType,
        koboLocationValue: normalizedKoboLocationValue,
        koboContentSourceProgressPercent: normalizedKoboContentSourceProgressPercent,
        koreaderProgress: normalizedKoreaderProgress,
        updatedAt: now,
        ...narrationColumns,
        ...textColumns,
      })
      .onConflictDoUpdate({
        target: [readingProgress.bookFileId, readingProgress.userId],
        // Clients get milliseconds through JSON, including for older rows stamped by Postgres.
        setWhere: editedAt
          ? sql`extract(epoch from date_trunc('milliseconds', greatest(${readingProgress.updatedAt}, ${positionStamp}))) * 1000 <= ${editedAt.getTime()}`
          : undefined,
        set: {
          cfi,
          pageNumber,
          percentage,
          ...markerColumns,
          koboLocationSource: normalizedKoboLocationSource,
          koboLocationType: normalizedKoboLocationType,
          koboLocationValue: normalizedKoboLocationValue,
          koboContentSourceProgressPercent: normalizedKoboContentSourceProgressPercent,
          koreaderProgress: normalizedKoreaderProgress,
          updatedAt: now,
          // Absent halves keep whatever is stored: a text write must not blank the narration
          // position, and a narration write must not blank the text one.
          ...narrationColumns,
          ...textColumns,
        },
      });

    if (editedAt) {
      const rows = await upsert.returning({ fileId: readingProgress.bookFileId });
      if (rows.length === 0) return false;
    } else {
      await upsert;
    }

    // Reading in BookOrbit is fresher intent than the reset that came before it, and it is
    // the way out for a device that never pulls and would otherwise have every push held
    // back indefinitely.
    await this.db.delete(koreaderProgressResets).where(and(eq(koreaderProgressResets.userId, userId), eq(koreaderProgressResets.bookFileId, fileId)));
    return true;
  }

  async upsertSyncedEpubProgressIfNewer(params: {
    userId: number;
    fileId: number;
    cfi: string;
    percentage: number;
    positionSeconds: number | null;
    mediaOverlayFragment: string | null;
    mediaOverlaySectionIndex: number | null;
    koreaderProgress: string | null;
    sourceUpdatedAt: Date;
    savedFrom: string | null;
  }): Promise<boolean> {
    // A marker moved here moves the narration's stamp with it, or a comparison of stamps would
    // prefer the text position over a newer marker.
    const narrationColumns =
      params.positionSeconds != null
        ? { narrationPercentage: this.clampProgressPercentage(params.percentage), narrationUpdatedAt: params.sourceUpdatedAt }
        : {};
    const rows = await this.db
      .insert(readingProgress)
      .values({
        userId: params.userId,
        bookFileId: params.fileId,
        cfi: params.cfi,
        pageNumber: null,
        percentage: params.percentage,
        positionSeconds: params.positionSeconds,
        mediaOverlayFragment: params.mediaOverlayFragment,
        mediaOverlaySectionIndex: params.mediaOverlaySectionIndex,
        koreaderProgress: this.normalizeKoreaderProgress(params.koreaderProgress),
        updatedAt: params.sourceUpdatedAt,
        lastReadAt: params.sourceUpdatedAt,
        textUpdatedAt: params.sourceUpdatedAt,
        savedFrom: params.savedFrom,
        ...narrationColumns,
      })
      .onConflictDoUpdate({
        target: [readingProgress.bookFileId, readingProgress.userId],
        set: {
          cfi: params.cfi,
          pageNumber: null,
          percentage: params.percentage,
          positionSeconds: params.positionSeconds,
          mediaOverlayFragment: params.mediaOverlayFragment,
          mediaOverlaySectionIndex: params.mediaOverlaySectionIndex,
          koreaderProgress: this.normalizeKoreaderProgress(params.koreaderProgress),
          updatedAt: params.sourceUpdatedAt,
          lastReadAt: params.sourceUpdatedAt,
          textUpdatedAt: params.sourceUpdatedAt,
          savedFrom: params.savedFrom,
          ...narrationColumns,
        },
        setWhere: lte(readingProgress.updatedAt, params.sourceUpdatedAt),
      })
      .returning({ fileId: readingProgress.bookFileId });

    if (rows.length === 0) return false;
    await this.db
      .delete(koreaderProgressResets)
      .where(and(eq(koreaderProgressResets.userId, params.userId), eq(koreaderProgressResets.bookFileId, params.fileId)));
    return true;
  }

  /**
   * Moves the narration marker to a sentence a text position reached, unless narration was saved
   * at or after `sourceUpdatedAt`. Seconds are cleared so every client resumes from the sentence.
   * The row's own stamps stay, as for a Kobo location: the marker followed the reader, it did not
   * read anything itself.
   */
  async advanceNarrationMarker(params: {
    userId: number;
    fileId: number;
    mediaOverlayFragment: string;
    mediaOverlaySectionIndex: number;
    percentage: number;
    sourceUpdatedAt: Date;
  }): Promise<boolean> {
    const rows = await this.db
      .update(readingProgress)
      .set({
        positionSeconds: null,
        mediaOverlayFragment: params.mediaOverlayFragment,
        mediaOverlaySectionIndex: params.mediaOverlaySectionIndex,
        narrationPercentage: this.clampProgressPercentage(params.percentage),
        narrationUpdatedAt: params.sourceUpdatedAt,
        updatedAt: sql`"reading_progress"."updated_at"`,
        lastReadAt: sql`"reading_progress"."last_read_at"`,
      })
      .where(
        and(
          eq(readingProgress.userId, params.userId),
          eq(readingProgress.bookFileId, params.fileId),
          or(isNull(readingProgress.narrationUpdatedAt), lt(readingProgress.narrationUpdatedAt, params.sourceUpdatedAt)),
        ),
      )
      .returning({ fileId: readingProgress.bookFileId });
    return rows.length > 0;
  }

  /**
   * The row a reset leaves on a read-along: the text at the start and the narration marker on the
   * first narrated sentence, both stamped with the reset. A write that landed since the reset wins.
   */
  async startNarrationAfterReset(params: {
    userId: number;
    fileId: number;
    mediaOverlayFragment: string;
    mediaOverlaySectionIndex: number;
    resetAt: Date;
  }): Promise<boolean> {
    const rows = await this.db
      .insert(readingProgress)
      .values({
        userId: params.userId,
        bookFileId: params.fileId,
        percentage: 0,
        mediaOverlayFragment: params.mediaOverlayFragment,
        mediaOverlaySectionIndex: params.mediaOverlaySectionIndex,
        narrationPercentage: 0,
        narrationUpdatedAt: params.resetAt,
        textUpdatedAt: params.resetAt,
        updatedAt: params.resetAt,
        lastReadAt: params.resetAt,
      })
      .onConflictDoNothing()
      .returning({ fileId: readingProgress.bookFileId });
    return rows.length > 0;
  }

  async syncKoboReadingStateFromProgress(
    userId: number,
    fileId: number,
    percentage: number,
    koboLocationSource?: string | null,
    koboLocationType?: string | null,
    koboLocationValue?: string | null,
    koboContentSourceProgressPercent?: number | null,
  ): Promise<boolean> {
    const [file] = await this.db
      .select({
        bookId: bookFiles.bookId,
        primaryFileId: books.primaryFileId,
        format: bookFiles.format,
        markAsFinishedPercentComplete: libraries.markAsFinishedPercentComplete,
      })
      .from(bookFiles)
      .innerJoin(books, eq(books.id, bookFiles.bookId))
      .innerJoin(libraries, eq(libraries.id, books.libraryId))
      .where(eq(bookFiles.id, fileId))
      .limit(1);

    if (!file || file.primaryFileId !== fileId || (file.format !== 'epub' && file.format !== 'kepub')) return false;

    const clampedPercentage = this.clampProgressPercentage(percentage);
    const normalizedKoboLocationSource = this.normalizeKoboLocationPart(koboLocationSource);
    const normalizedKoboLocationType = this.normalizeKoboLocationPart(koboLocationType);
    const normalizedKoboLocationValue = this.normalizeKoboLocationPart(koboLocationValue);
    const normalizedKoboContentSourceProgressPercent = this.clampNullableProgressPercentage(koboContentSourceProgressPercent);
    // Location values are optional: without them the bookmark advances percent-only and the
    // precise KoboSpan Location is computed server-side at delivery time.
    const hasLocation = Boolean(normalizedKoboLocationSource && normalizedKoboLocationType === 'KoboSpan' && normalizedKoboLocationValue);

    const now = new Date();

    const [existing] = await this.db
      .select({
        entitlementId: koboReadingStates.entitlementId,
        createdAtKobo: koboReadingStates.createdAtKobo,
        lastModifiedKobo: koboReadingStates.lastModifiedKobo,
        priorityTimestamp: koboReadingStates.priorityTimestamp,
        currentBookmark: koboReadingStates.currentBookmark,
        statistics: koboReadingStates.statistics,
        statusInfo: koboReadingStates.statusInfo,
      })
      .from(koboReadingStates)
      .where(and(eq(koboReadingStates.userId, userId), eq(koboReadingStates.bookId, file.bookId)))
      .limit(1);

    const existingBookmark = this.asJsonObj(existing?.currentBookmark);
    const existingStatusInfo = this.asJsonObj(existing?.statusInfo);
    const nowIso = advanceIsoTimestamp(
      now,
      existing?.lastModifiedKobo,
      existing?.priorityTimestamp,
      typeof existingBookmark?.LastModified === 'string' ? existingBookmark.LastModified : null,
      typeof existingStatusInfo?.LastModified === 'string' ? existingStatusInfo.LastModified : null,
    );
    if (
      hasLocation &&
      this.isKoboBookmarkCurrent(
        existingBookmark,
        clampedPercentage,
        normalizedKoboLocationSource,
        normalizedKoboLocationType,
        normalizedKoboLocationValue,
        normalizedKoboContentSourceProgressPercent,
      )
    ) {
      return true;
    }
    if (!hasLocation && this.isKoboBookmarkPercentCurrent(existingBookmark, clampedPercentage)) {
      return true;
    }

    const currentBookmark: JsonObj = {
      ...(existingBookmark ?? {}),
      LastModified: nowIso,
      ProgressPercent: clampedPercentage,
    };
    if (hasLocation) {
      currentBookmark.Location = {
        Source: normalizedKoboLocationSource,
        Type: normalizedKoboLocationType,
        Value: normalizedKoboLocationValue,
      };
      if (normalizedKoboContentSourceProgressPercent !== null) {
        currentBookmark.ContentSourceProgressPercent = normalizedKoboContentSourceProgressPercent;
      } else {
        delete currentBookmark.ContentSourceProgressPercent;
      }
    } else {
      // The hub position moved and no KoboSpan describes it. Keeping the previous Location
      // would ship a bookmark whose position contradicts its own percent, and the device
      // resumes from Location: it opens at the stale spot and pushes that percent back,
      // undoing the hub progress. Percent-only is the honest degradation; the reading-state
      // pull path fills the Location back in whenever it can convert the cfi.
      delete currentBookmark.Location;
      delete currentBookmark.ContentSourceProgressPercent;
    }
    const statusInfo = {
      ...(existingStatusInfo ?? {}),
      LastModified: nowIso,
      Status: this.deriveKoboStatus(clampedPercentage, file.markAsFinishedPercentComplete),
    };
    const statistics = this.asJsonObj(existing?.statistics) ?? { LastModified: nowIso };

    await this.db
      .insert(koboReadingStates)
      .values({
        userId,
        bookId: file.bookId,
        entitlementId: existing?.entitlementId ?? String(file.bookId),
        createdAtKobo: existing?.createdAtKobo ?? nowIso,
        lastModifiedKobo: nowIso,
        priorityTimestamp: nowIso,
        currentBookmark,
        statistics,
        statusInfo,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [koboReadingStates.userId, koboReadingStates.bookId],
        set: {
          lastModifiedKobo: nowIso,
          priorityTimestamp: nowIso,
          currentBookmark,
          statistics,
          statusInfo,
          updatedAt: now,
        },
      });

    await this.markKoboSnapshotBookUnsyncedForReadingState(userId, file.bookId);
    return true;
  }

  async isKoboTwoWayProgressSyncEnabled(userId: number): Promise<boolean> {
    const [settings] = await this.db
      .select({ twoWayProgressSync: koboSyncSettings.twoWayProgressSync })
      .from(koboSyncSettings)
      .where(eq(koboSyncSettings.userId, userId))
      .limit(1);
    return settings?.twoWayProgressSync === true;
  }

  async clearFileProgress(userId: number, fileId: number): Promise<void> {
    const [file] = await this.db
      .select({ bookId: bookFiles.bookId, primaryFileId: books.primaryFileId })
      .from(bookFiles)
      .innerJoin(books, eq(books.id, bookFiles.bookId))
      .where(eq(bookFiles.id, fileId))
      .limit(1);

    await this.db.transaction(async (tx) => {
      await tx.delete(readingProgress).where(and(eq(readingProgress.userId, userId), eq(readingProgress.bookFileId, fileId)));
      await tx.delete(audiobookProgress).where(and(eq(audiobookProgress.userId, userId), eq(audiobookProgress.currentFileId, fileId)));
      await this.clearExternalDeviceProgress(tx, userId, [fileId]);
      // Kobo tracks the book through its primary file, so clearing a secondary file leaves
      // the device's bookmark alone.
      if (file && file.primaryFileId === fileId) await this.resetKoboReadingState(tx, userId, file.bookId);
    });
  }

  async clearBookProgress(userId: number, bookId: number): Promise<void> {
    await this.db.transaction(async (tx) => {
      const files = await tx.select({ id: bookFiles.id }).from(bookFiles).where(eq(bookFiles.bookId, bookId));
      const fileIds = files.map((file) => file.id);
      await tx.delete(readingProgress).where(and(eq(readingProgress.userId, userId), inArray(readingProgress.bookFileId, fileIds)));
      await tx.delete(audiobookProgress).where(and(eq(audiobookProgress.userId, userId), eq(audiobookProgress.bookId, bookId)));
      await this.clearExternalDeviceProgress(tx, userId, fileIds);
      await this.resetKoboReadingState(tx, userId, bookId);
    });
  }

  /**
   * Drops the KOReader per-device positions for these files and records the reset, so the
   * cleared position survives contact with a device. Deleting the shared row alone is not
   * enough: the sync path would keep serving the device row it left behind, and a device
   * that has not been told about the reset would push its own position straight back.
   *
   * Reading statistics are deliberately untouched. Clearing a position says nothing about
   * the time already spent in the book; only the full reading-state reset discards that.
   */
  private async clearExternalDeviceProgress(tx: BookRepositoryTx, userId: number, fileIds: number[]): Promise<void> {
    if (fileIds.length === 0) return;
    await tx
      .delete(koreaderDeviceProgress)
      .where(
        and(
          eq(koreaderDeviceProgress.userId, userId),
          inArray(koreaderDeviceProgress.bookFileId, fileIds),
          eq(koreaderDeviceProgress.orphaned, false),
        ),
      );
    // Deleted rather than upserted so a repeat reset cascades away the per-device convergence
    // rows: every device has to take the new reset, including ones that took the last one.
    await tx
      .delete(koreaderProgressResets)
      .where(and(eq(koreaderProgressResets.userId, userId), inArray(koreaderProgressResets.bookFileId, fileIds)));
    await tx.insert(koreaderProgressResets).values(fileIds.map((bookFileId) => ({ userId, bookFileId })));
  }

  /**
   * Winds the Kobo bookmark back to the start of the book, matching what the full reading
   * state reset does. Without this a Kobo device resumes from its own bookmark and reports
   * that position back, undoing the reset the same way KOReader does.
   */
  private async resetKoboReadingState(tx: BookRepositoryTx, userId: number, bookId: number): Promise<void> {
    const [existing] = await tx
      .select({
        lastModifiedKobo: koboReadingStates.lastModifiedKobo,
        priorityTimestamp: koboReadingStates.priorityTimestamp,
        currentBookmark: koboReadingStates.currentBookmark,
        statistics: koboReadingStates.statistics,
        statusInfo: koboReadingStates.statusInfo,
      })
      .from(koboReadingStates)
      .where(and(eq(koboReadingStates.userId, userId), eq(koboReadingStates.bookId, bookId)))
      .limit(1);
    if (!existing) return;

    const now = new Date();
    const existingBookmark = this.asJsonObj(existing.currentBookmark);
    const existingStatusInfo = this.asJsonObj(existing.statusInfo);
    const nowIso = advanceIsoTimestamp(
      now,
      existing.lastModifiedKobo,
      existing.priorityTimestamp,
      typeof existingBookmark?.LastModified === 'string' ? existingBookmark.LastModified : null,
      typeof existingStatusInfo?.LastModified === 'string' ? existingStatusInfo.LastModified : null,
    );

    await tx
      .update(koboReadingStates)
      .set({
        lastModifiedKobo: nowIso,
        priorityTimestamp: nowIso,
        currentBookmark: { LastModified: nowIso, ProgressPercent: 0 },
        statistics: { ...(this.asJsonObj(existing.statistics) ?? {}), LastModified: nowIso },
        statusInfo: { ...(existingStatusInfo ?? {}), LastModified: nowIso, Status: 'ReadyToRead', TimesStartedReading: 0 },
        updatedAt: now,
      })
      .where(and(eq(koboReadingStates.userId, userId), eq(koboReadingStates.bookId, bookId)));

    await tx.execute(sql`
      UPDATE ${koboSnapshotBooks} AS sb
      SET synced = false,
          is_new = false
      FROM ${koboLibrarySnapshots} AS snap
      WHERE snap.id = sb.snapshot_id
        AND snap.user_id = ${userId}
        AND sb.book_id = ${bookId}
        AND sb.pending_delete = false
        AND sb.removed_by_device = false
    `);
  }

  private clampProgressPercentage(value: number): number {
    if (!Number.isFinite(value)) return 0;
    return Math.max(0, Math.min(100, value));
  }

  private clampNullableProgressPercentage(value: number | null | undefined): number | null {
    return typeof value === 'number' && Number.isFinite(value) ? this.clampProgressPercentage(value) : null;
  }

  private normalizeKoboLocationPart(value: string | null | undefined): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  private normalizeKoreaderProgress(value: string | null | undefined): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return /^\/body(?:\[1\])?\/DocFragment\[/.test(trimmed) ? trimmed : null;
  }

  private asJsonObj(value: unknown): JsonObj | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return value as JsonObj;
  }

  private extractKoboPercent(bookmark: JsonObj | null): number | null {
    const candidate = bookmark?.ProgressPercent;
    return typeof candidate === 'number' ? this.clampProgressPercentage(candidate) : null;
  }

  private extractKoboContentSourceProgressPercent(bookmark: JsonObj | null): number | null {
    const candidate = bookmark?.ContentSourceProgressPercent;
    return typeof candidate === 'number' ? this.clampProgressPercentage(candidate) : null;
  }

  private isKoboBookmarkCurrent(
    bookmark: JsonObj | null,
    percentage: number,
    koboLocationSource: string | null,
    koboLocationType: string | null,
    koboLocationValue: string | null,
    koboContentSourceProgressPercent: number | null,
  ): boolean {
    const existingPercent = this.extractKoboPercent(bookmark);
    if (existingPercent === null || Math.abs(existingPercent - percentage) >= PROGRESS_EPSILON) return false;

    if (!koboLocationSource || !koboLocationType || !koboLocationValue) return !this.hasNonInternalBookmarkFields(bookmark);

    const location = this.asJsonObj(bookmark?.Location);
    if (location?.Source !== koboLocationSource || location.Type !== koboLocationType || location.Value !== koboLocationValue) return false;

    if (koboContentSourceProgressPercent === null) {
      return this.extractKoboContentSourceProgressPercent(bookmark) === null;
    }
    const existingSourcePercent = this.extractKoboContentSourceProgressPercent(bookmark);
    return existingSourcePercent !== null && Math.abs(existingSourcePercent - koboContentSourceProgressPercent) < PROGRESS_EPSILON;
  }

  private hasNonInternalBookmarkFields(bookmark: JsonObj | null): boolean {
    if (!bookmark) return false;
    return Object.keys(bookmark).some((key) => key !== 'LastModified' && key !== 'ProgressPercent');
  }

  private isKoboBookmarkPercentCurrent(bookmark: JsonObj | null, percentage: number): boolean {
    const existingPercent = this.extractKoboPercent(bookmark);
    return existingPercent !== null && Math.abs(existingPercent - percentage) < PROGRESS_EPSILON;
  }

  /**
   * Uses the library's finished threshold so the device agrees with the read status
   * BookOrbit derives from the same percentage; requiring 100 left books BookOrbit
   * calls read showing as Reading on Kobo.
   */
  private deriveKoboStatus(percentage: number, markAsFinishedPercentComplete: number): string {
    const threshold = Number.isFinite(markAsFinishedPercentComplete) ? Math.min(100, Math.max(1, markAsFinishedPercentComplete)) : 100;
    if (hasReachedProgressThreshold(percentage, threshold)) return 'Finished';
    return percentage > 0 ? 'Reading' : 'ReadyToRead';
  }

  private async markKoboSnapshotBookUnsyncedForReadingState(userId: number, bookId: number): Promise<void> {
    await this.db.execute(sql`
      UPDATE ${koboSnapshotBooks} AS sb
      SET synced = false,
          is_new = false
      FROM ${koboLibrarySnapshots} AS snap
      WHERE snap.id = sb.snapshot_id
        AND snap.user_id = ${userId}
        AND sb.book_id = ${bookId}
        AND sb.synced = true
        AND sb.pending_delete = false
        AND sb.removed_by_device = false
    `);
  }
}
