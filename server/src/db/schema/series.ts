import { sql } from 'drizzle-orm';
import { check, date, index, integer, jsonb, pgTable, primaryKey, serial, text, timestamp, uniqueIndex, varchar } from 'drizzle-orm/pg-core';

import { SERIES_SORT_NAME_MAX_LENGTH } from '@bookorbit/types';
import type { IssueNaming, SeriesKind, SeriesUnit, SortTextSource } from '@bookorbit/types';

import { books } from './books';

/** What a magazine remembers about the names of its files. */
export type MagazineNaming = {
  /** What a person said a two-way shape means. */
  answers?: IssueNaming;
  /** What its issues are stored by now: the answers, plus what the names themselves settled. Null where only a person can say. */
  read?: { [Shape in keyof IssueNaming]?: IssueNaming[Shape] | null };
  /** Normalized names its folders still carry after a person renamed it, so the next issue joins it. */
  folderNames?: string[];
  /** Names were read since the last pass over all of them. Survives a restart. */
  pending?: boolean;
};

export const bookSeries = pgTable(
  'book_series',
  {
    id: serial('id').primaryKey(),
    name: varchar('name', { length: 500 }).notNull(),
    normalizedName: varchar('normalized_name', { length: 500 }).notNull(),
    /** The filing text of Library Order for every member of the series. Null while an automatic value has not been generated yet. */
    sortName: varchar('sort_name', { length: SERIES_SORT_NAME_MAX_LENGTH }),
    /** Embedded values come only from migrated libraries. Only `manual` survives a rename and a rebuild. */
    sortNameSource: varchar('sort_name_source', { length: 8 }).$type<SortTextSource>().notNull().default('auto'),
    /** The article rules version that generated an automatic `sortName`; null until generated. */
    sortNameRulesVersion: integer('sort_name_rules_version'),
    /** Natural comparison key of `name`, compared with COLLATE "C". See `bookorbit_natural_key_v1`. */
    nameKey: text('name_key').generatedAlwaysAs(sql`public.bookorbit_natural_key_v1(name)`),
    /** Natural comparison key of what Library Order files the series under. */
    sortNameKey: text('sort_name_key').generatedAlwaysAs(sql`public.bookorbit_natural_key_v1(COALESCE(sort_name, name))`),
    /** A set of books, or a magazine whose books are issues ordered by date. Each kind has its own names. */
    kind: varchar('kind', { length: 12 }).$type<SeriesKind>().notNull().default('books'),
    /** How a magazine's file names are read: what a person answered, and the folder names it goes by. */
    issueNaming: jsonb('issue_naming').$type<MagazineNaming>(),
    expectedBookCount: integer('expected_book_count'),
    expectedBookCountSource: varchar('expected_book_count_source', { length: 50 }),
    expectedBookCountUpdatedAt: timestamp('expected_book_count_updated_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    uniqueIndex('book_series_normalized_name_kind_uidx').on(t.normalizedName, t.kind),
    index('book_series_kind_idx')
      .on(t.kind)
      .where(sql`${t.kind} <> 'books'`),
    index('book_series_name_trgm_idx').using('gin', t.name.op('gin_trgm_ops')),
    index('book_series_name_unaccent_trgm_idx').using('gin', sql`public.bookorbit_unaccent(${t.name}) gin_trgm_ops`),
    index('book_series_name_lower_idx').on(sql`lower(${t.name})`),
    index('book_series_name_key_idx').on(sql`(${t.nameKey} COLLATE "C")`, t.id),
    index('book_series_sort_name_key_idx').on(sql`(${t.sortNameKey} COLLATE "C")`, t.id),
    check('book_series_sort_name_source_chk', sql`${t.sortNameSource} in ('auto', 'embedded', 'manual')`),
    check('book_series_kind_chk', sql`${t.kind} in ('books', 'periodical')`),
    // Ceiling mirrors MAX_SERIES_TOTAL_BOOKS; a provider cannot persist a total that would
    // make the series gap finder enumerate an unbounded range.
    check(
      'book_series_expected_book_count_range_chk',
      sql`${t.expectedBookCount} IS NULL OR (${t.expectedBookCount} >= 1 AND ${t.expectedBookCount} <= 10000)`,
    ),
  ],
);

export type BookSeries = typeof bookSeries.$inferSelect;
export type NewBookSeries = typeof bookSeries.$inferInsert;

export const bookSeriesMemberships = pgTable(
  'book_series_memberships',
  {
    bookId: integer('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    seriesId: integer('series_id')
      .notNull()
      .references(() => bookSeries.id, { onDelete: 'cascade' }),
    seriesIndex: varchar('series_index', { length: 20 }),
    /** Volume, chapter or issue; null is unclassified and behaves as a volume. */
    seriesUnit: varchar('series_unit', { length: 10 }).$type<SeriesUnit>(),
    /** The volume a chapter or issue belongs to, read from its file name (`v03 c012` gives 3). */
    seriesVolumeIndex: varchar('series_volume_index', { length: 20 }),
    /**
     * The date an issue sits at in its magazine, derived from the book's published date by
     * `SeriesMembershipService.syncOrderDates`. Null for an undated issue and in every book series.
     */
    seriesOrderDate: date('series_order_date', { mode: 'string' }),
    displayOrder: integer('display_order').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    primaryKey({ columns: [t.bookId, t.seriesId] }),
    uniqueIndex('book_series_memberships_book_display_uidx').on(t.bookId, t.displayOrder),
    index('book_series_memberships_series_order_book_idx').on(
      t.seriesId,
      sql`(CASE WHEN ${t.seriesUnit} IN ('chapter', 'issue') THEN 1 WHEN ${t.seriesUnit} IS NULL AND ${t.seriesIndex} IS NULL THEN 2 ELSE 0 END)`,
      t.seriesOrderDate,
      sql`(ARRAY[split_part(${t.seriesVolumeIndex}, '.', 1)::numeric, CASE WHEN ${t.seriesVolumeIndex} IS NULL THEN NULL WHEN strpos(${t.seriesVolumeIndex}, '.') = 0 THEN -1::numeric ELSE split_part(${t.seriesVolumeIndex}, '.', 2)::numeric END])`,
      sql`(CASE WHEN ${t.seriesIndex} IS NULL THEN NULL ELSE ARRAY[split_part(${t.seriesIndex}, '.', 1)::numeric, CASE WHEN strpos(${t.seriesIndex}, '.') = 0 THEN -1::numeric ELSE split_part(${t.seriesIndex}, '.', 2)::numeric END] END)`,
      sql`${t.seriesIndex} COLLATE "C"`,
      t.bookId,
    ),
    // A magazine's newest issues and one year of it, without reading its other issues.
    index('book_series_memberships_series_order_date_idx')
      .on(t.seriesId, t.seriesOrderDate, t.bookId)
      .where(sql`${t.seriesOrderDate} is not null`),
    index('book_series_memberships_book_display_idx').on(t.bookId, t.displayOrder),
    check('book_series_memberships_display_order_nonnegative_chk', sql`${t.displayOrder} >= 0`),
    check('book_series_memberships_series_index_format_chk', sql`${t.seriesIndex} is null or ${t.seriesIndex} ~ '^[0-9]+([.][0-9]+)?$'`),
    check('book_series_memberships_series_unit_chk', sql`${t.seriesUnit} is null or ${t.seriesUnit} in ('volume', 'chapter', 'issue')`),
    check(
      'book_series_memberships_series_volume_index_format_chk',
      sql`${t.seriesVolumeIndex} is null or ${t.seriesVolumeIndex} ~ '^[0-9]+([.][0-9]+)?$'`,
    ),
  ],
);

export type BookSeriesMembership = typeof bookSeriesMemberships.$inferSelect;
export type NewBookSeriesMembership = typeof bookSeriesMemberships.$inferInsert;
