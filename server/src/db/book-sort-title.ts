import { sql, type SQL } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import {
  BOOK_SORT_TITLE_MAX_LENGTH,
  SERIES_SORT_NAME_MAX_LENGTH,
  SORT_TEXT_RULES_VERSION,
  generateSeriesSortName,
  generateSortTitle,
  seriesSortRulesLanguage,
  sortRulesLanguageWithRules,
  type SeriesMemberLanguage,
  type SortTextSource,
} from '@bookorbit/types';

import * as schema from './schema';

type Db = NodePgDatabase<typeof schema>;
export type SortTextExecutor = Pick<Db, 'execute'>;

const ID_CHUNK = 500;

/** A book's title and language as they were before a write; the inputs of an automatic Sort Title. */
export type SortInputs = Map<number, { title: string | null; language: string | null }>;

function uniqueSafeIds(ids: readonly number[]): number[] {
  return [...new Set(ids)].filter((id) => Number.isSafeInteger(id));
}

function intArray(ids: readonly number[]) {
  return sql`ARRAY[${sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  )}]::int[]`;
}

function chunked<T>(values: readonly T[], size = ID_CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < values.length; i += size) out.push(values.slice(i, i + size));
  return out;
}

function clean(value: string | null | undefined, max: number): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  return trimmed.length > max
    ? trimmed
        .slice(0, max)
        .replace(/[\uD800-\uDBFF]$/u, '')
        .trim()
    : trimmed;
}

function rowCount(result: unknown): number {
  return Number((result as { rowCount?: number }).rowCount ?? 0);
}

type BookSortRow = {
  book_id: number;
  title: string | null;
  language: string | null;
  sort_title: string | null;
  source: SortTextSource;
  version: number | null;
};

async function readBookRows(executor: SortTextExecutor, ids: readonly number[]): Promise<BookSortRow[]> {
  const rows: BookSortRow[] = [];
  for (const part of chunked(ids)) {
    const result = await executor.execute<BookSortRow>(sql`
      SELECT book_id, title, language, sort_title, sort_title_source AS source, sort_title_rules_version AS version
      FROM book_metadata
      WHERE book_id = ANY(${intArray(part)})
    `);
    rows.push(...result.rows);
  }
  return rows;
}

/** Whether a `book_metadata` patch names a column an automatic Sort Title depends on. */
export function touchesSortInputs(fields: object): boolean {
  return Object.prototype.hasOwnProperty.call(fields, 'title') || Object.prototype.hasOwnProperty.call(fields, 'language');
}

/**
 * Takes the title and language a write is about to change. Pass the result to
 * `refreshSortTitlesForBooks` once the write has landed, so an untouched title keeps its embedded
 * value and an untouched automatic value is not rewritten.
 */
export async function captureSortInputs(executor: SortTextExecutor, bookIds: readonly number[]): Promise<SortInputs> {
  const inputs: SortInputs = new Map();
  for (const row of await readBookRows(executor, uniqueSafeIds(bookIds)))
    inputs.set(Number(row.book_id), { title: row.title, language: row.language });
  return inputs;
}

type BookSortUpdate = { current: BookSortRow; sortTitle: string | null };

async function writeBookSortUpdates(executor: SortTextExecutor, updates: readonly BookSortUpdate[]): Promise<number> {
  let written = 0;
  for (const part of chunked(updates, 200)) {
    const values = sql.join(
      part.map(
        ({ current, sortTitle }) =>
          sql`(${current.book_id}::int, ${sortTitle}::varchar, ${current.source}::varchar, ${current.title}::varchar, ${current.language}::varchar, ${current.sort_title}::varchar, ${current.version}::int)`,
      ),
      sql`, `,
    );
    // The expected source keeps a regeneration from overwriting an edit that landed after the read.
    const result = await executor.execute(sql`
      UPDATE book_metadata bm
      SET sort_title = v.sort_title, sort_title_source = 'auto', sort_title_rules_version = ${SORT_TEXT_RULES_VERSION}
      FROM (VALUES ${values}) AS v(book_id, sort_title, expected_source, expected_title, expected_language, expected_sort, expected_version)
      WHERE bm.book_id = v.book_id AND bm.sort_title_source = v.expected_source
        AND bm.title IS NOT DISTINCT FROM v.expected_title
        AND bm.language IS NOT DISTINCT FROM v.expected_language
        AND bm.sort_title IS NOT DISTINCT FROM v.expected_sort
        AND bm.sort_title_rules_version IS NOT DISTINCT FROM v.expected_version
    `);
    written += rowCount(result);
  }
  return written;
}

/**
 * Regenerates the automatic Sort Title of each book and, where a language changed, the automatic
 * Sort Name of its series. With `before`, only a book whose title or language differs from it is
 * touched, and a changed title also drops an embedded value, which described the old title (unless
 * `keepEmbedded` says the write carried the new title's own embedded value). With `languageChanged`,
 * every automatic value is recomputed for its current language and its series is refreshed without
 * dropping embedded values. Without either, only missing or older-rules automatic values are rebuilt.
 * A manual value is never touched. Returns how many Sort Titles were written.
 */
export async function refreshSortTitlesForBooks(
  executor: SortTextExecutor,
  bookIds: readonly number[],
  before?: SortInputs,
  options: { languageChanged?: boolean; keepEmbedded?: boolean; recomputeAuto?: boolean } = {},
): Promise<number> {
  const ids = uniqueSafeIds(bookIds);
  if (ids.length === 0) return 0;

  const updates: BookSortUpdate[] = [];
  const languageChanged: number[] = [];
  for (const row of await readBookRows(executor, ids)) {
    const bookId = Number(row.book_id);
    const prior = before?.get(bookId);
    const titleDiffers = before !== undefined && (prior === undefined || prior.title !== row.title);
    const titleInvalidatesEmbedded = titleDiffers && !options.keepEmbedded;
    const languageDiffers = options.languageChanged === true || (before !== undefined && (prior === undefined || prior.language !== row.language));
    if (languageDiffers) languageChanged.push(bookId);
    if (row.source === 'manual') continue;
    if (row.source === 'embedded' && !titleInvalidatesEmbedded) continue;
    if (before === undefined && !options.languageChanged && !options.recomputeAuto && row.version !== null && row.version >= SORT_TEXT_RULES_VERSION)
      continue;
    if (
      row.source === 'auto' &&
      before !== undefined &&
      !titleDiffers &&
      !languageDiffers &&
      !options.recomputeAuto &&
      row.version === SORT_TEXT_RULES_VERSION
    )
      continue;

    const generated = clean(generateSortTitle(row.title, row.language), BOOK_SORT_TITLE_MAX_LENGTH);
    if (row.source === 'auto' && row.version === SORT_TEXT_RULES_VERSION && row.sort_title === generated) continue;
    updates.push({ current: row, sortTitle: generated });
  }

  const written = await writeBookSortUpdates(executor, updates);
  if (languageChanged.length > 0) await refreshSeriesSortNamesForBooks(executor, languageChanged);
  return written;
}

/** Sets a manual Sort Title, or returns the book to an automatic one when the value is blank or null. */
export async function setSortTitleOverride(executor: SortTextExecutor, bookId: number, value: string | null | undefined): Promise<void> {
  const text = clean(value, BOOK_SORT_TITLE_MAX_LENGTH);
  if (text === null) {
    await executor.execute(sql`
      UPDATE book_metadata
      SET sort_title = NULL, sort_title_source = 'auto', sort_title_rules_version = NULL
      WHERE book_id = ${bookId}
    `);
    await refreshSortTitlesForBooks(executor, [bookId]);
    return;
  }
  await executor.execute(sql`
    UPDATE book_metadata
    SET sort_title = ${text}, sort_title_source = 'manual', sort_title_rules_version = NULL
    WHERE book_id = ${bookId}
  `);
}

export type EmbeddedSortTitle = {
  bookId: number;
  sortTitle: string | null | undefined;
  /** From the same file as the Sort Title, which describes this title alone. */
  displayTitle?: string | null;
};

/** Imported text can replace an automatic value. If it matches generation, keep the value automatic for future rule changes. */
export async function applyEmbeddedSortTitles(executor: SortTextExecutor, entries: readonly EmbeddedSortTitle[]): Promise<number> {
  const wanted = new Map<number, { text: string; displayTitle?: string | null }>();
  for (const { bookId, sortTitle, displayTitle } of entries) {
    const text = clean(sortTitle, BOOK_SORT_TITLE_MAX_LENGTH);
    if (text !== null && Number.isSafeInteger(bookId)) wanted.set(bookId, { text, displayTitle });
  }

  const updates: SQL[] = [];
  for (const row of await readBookRows(executor, [...wanted.keys()])) {
    if (row.source === 'manual') continue;
    const wantedValue = wanted.get(Number(row.book_id));
    if (!wantedValue) continue;
    const { text, displayTitle } = wantedValue;
    if (displayTitle !== undefined && clean(displayTitle, 1000) !== row.title?.trim()) continue;

    const generated = clean(generateSortTitle(row.title, row.language), BOOK_SORT_TITLE_MAX_LENGTH);
    const source = text === generated ? 'auto' : 'embedded';
    const version = source === 'auto' ? SORT_TEXT_RULES_VERSION : null;
    if (row.sort_title === text && row.source === source && row.version === version) continue;
    updates.push(sql`(${row.book_id}::int, ${text}::varchar, ${source}::varchar, ${version}::int, ${row.title}::varchar,
      ${row.language}::varchar, ${row.source}::varchar, ${row.sort_title}::varchar, ${row.version}::int)`);
  }

  let embedded = 0;
  for (const part of chunked(updates, 200)) {
    const result = await executor.execute<{ source: SortTextSource }>(sql`
      UPDATE book_metadata bm
      SET sort_title = v.sort_title, sort_title_source = v.source, sort_title_rules_version = v.version
      FROM (VALUES ${sql.join(part, sql`, `)}) AS v(book_id, sort_title, source, version, expected_title, expected_language,
        expected_source, expected_sort, expected_version)
      WHERE bm.book_id = v.book_id AND bm.sort_title_source = v.expected_source
        AND bm.title IS NOT DISTINCT FROM v.expected_title AND bm.language IS NOT DISTINCT FROM v.expected_language
        AND bm.sort_title IS NOT DISTINCT FROM v.expected_sort AND bm.sort_title_rules_version IS NOT DISTINCT FROM v.expected_version
      RETURNING bm.sort_title_source AS source
    `);
    embedded += result.rows.filter((row) => row.source === 'embedded').length;
  }
  return embedded;
}

/** Returns each book's manual Sort Title to an automatic one. Imported and automatic values are left alone. */
export async function resetManualSortTitles(executor: SortTextExecutor, bookIds: readonly number[]): Promise<number> {
  let reset = 0;
  for (const part of chunked(uniqueSafeIds(bookIds))) {
    const result = await executor.execute<{ book_id: number }>(sql`
      UPDATE book_metadata
      SET sort_title = NULL, sort_title_source = 'auto', sort_title_rules_version = NULL
      WHERE book_id = ANY(${intArray(part)}) AND sort_title_source = 'manual'
      RETURNING book_id
    `);
    const resetIds = result.rows.map((row) => Number(row.book_id));
    reset += resetIds.length;
    await refreshSortTitlesForBooks(executor, resetIds);
  }
  return reset;
}

/** Whether any automatic Sort Title is missing or was generated by older rules. */
export async function hasStaleBookSortTitles(executor: SortTextExecutor): Promise<boolean> {
  const result = await executor.execute<{ found: boolean }>(sql`
    SELECT EXISTS (
      SELECT 1 FROM book_metadata
      WHERE sort_title_source = 'auto' AND (sort_title_rules_version IS NULL OR sort_title_rules_version < ${SORT_TEXT_RULES_VERSION})
    ) AS found
  `);
  return Boolean(result.rows[0]?.found);
}

/** Rebuilds the next batch of stale automatic Sort Titles after `afterBookId`. `lastBookId` is null when nothing is left. */
export async function rebuildBookSortTitleBatch(
  executor: SortTextExecutor,
  afterBookId: number,
  limit: number,
): Promise<{ lastBookId: number | null; written: number }> {
  const result = await executor.execute<{ book_id: number }>(sql`
    SELECT book_id FROM book_metadata
    WHERE book_id > ${afterBookId}
      AND sort_title_source = 'auto'
      AND (sort_title_rules_version IS NULL OR sort_title_rules_version < ${SORT_TEXT_RULES_VERSION})
    ORDER BY book_id
    LIMIT ${limit}
  `);
  const ids = result.rows.map((row) => Number(row.book_id));
  if (ids.length === 0) return { lastBookId: null, written: 0 };
  const written = await refreshSortTitlesForBooks(executor, ids);
  return { lastBookId: ids[ids.length - 1]!, written };
}

type SeriesSortRow = {
  id: number;
  name: string;
  sort_name: string | null;
  source: SortTextSource;
  version: number | null;
};

type SeriesLanguageRow = { series_id: number; language: string | null; members: number | string };

type SeriesSortUpdate = { current: SeriesSortRow; sortName: string };

async function readSeriesRows(executor: SortTextExecutor, ids: readonly number[]): Promise<SeriesSortRow[]> {
  const rows: SeriesSortRow[] = [];
  for (const part of chunked(ids)) {
    const result = await executor.execute<SeriesSortRow>(sql`
      SELECT id, name, sort_name, sort_name_source AS source, sort_name_rules_version AS version
      FROM book_series
      WHERE id = ANY(${intArray(part)})
      ORDER BY id
      FOR NO KEY UPDATE
    `);
    rows.push(...result.rows);
  }
  return rows;
}

/** Member counts by stored language, kept aggregated even for large series. */
export async function readSeriesMemberLanguages(
  executor: SortTextExecutor,
  seriesIds: readonly number[],
): Promise<Map<number, SeriesMemberLanguage[]>> {
  const languages = new Map<number, SeriesMemberLanguage[]>();
  for (const part of chunked(uniqueSafeIds(seriesIds))) {
    const result = await executor.execute<SeriesLanguageRow>(sql`
      SELECT bsm.series_id, bm.language, count(*) AS members
      FROM book_series_memberships bsm
      INNER JOIN book_metadata bm ON bm.book_id = bsm.book_id
      WHERE bsm.series_id = ANY(${intArray(part)}) AND bm.language IS NOT NULL
      GROUP BY bsm.series_id, bm.language
    `);
    for (const row of result.rows) {
      const list = languages.get(Number(row.series_id)) ?? [];
      list.push({ language: row.language, count: Number(row.members) });
      languages.set(Number(row.series_id), list);
    }
  }
  return languages;
}

export async function findSortSeriesIdsForBooks(executor: SortTextExecutor, booksFilter: SQL): Promise<number[]> {
  const result = await executor.execute<{ series_id: number }>(sql`
    SELECT DISTINCT bsm.series_id FROM book_series_memberships bsm
    JOIN ${schema.books} ON ${schema.books.id} = bsm.book_id
    WHERE ${booksFilter}
  `);
  return result.rows.map((row) => Number(row.series_id));
}

async function writeSeriesSortUpdates(executor: SortTextExecutor, updates: readonly SeriesSortUpdate[]): Promise<number> {
  let written = 0;
  for (const part of chunked(updates, 200)) {
    const values = sql.join(
      part.map(
        ({ current, sortName }) =>
          sql`(${Number(current.id)}::int, ${sortName}::varchar, ${current.source}::varchar, ${current.name}::varchar, ${current.sort_name}::varchar, ${current.version}::int)`,
      ),
      sql`, `,
    );
    // Expected columns keep a non-transactional refresh from overwriting a rename or edit that landed after the read.
    const result = await executor.execute(sql`
      UPDATE book_series bs
      SET sort_name = v.sort_name, sort_name_source = 'auto', sort_name_rules_version = ${SORT_TEXT_RULES_VERSION}
      FROM (VALUES ${values}) AS v(id, sort_name, expected_source, expected_name, expected_sort, expected_version)
      WHERE bs.id = v.id AND bs.sort_name_source = v.expected_source
        AND bs.name IS NOT DISTINCT FROM v.expected_name
        AND bs.sort_name IS NOT DISTINCT FROM v.expected_sort
        AND bs.sort_name_rules_version IS NOT DISTINCT FROM v.expected_version
    `);
    written += rowCount(result);
  }
  return written;
}

/**
 * Regenerates the automatic Sort Name of each series from its name and the languages of its
 * members. `renamed` also drops an embedded value, which described the old name. A manual value is
 * never touched. Returns how many Sort Names were written.
 */
export async function refreshSeriesSortNames(
  executor: SortTextExecutor,
  seriesIds: readonly number[],
  options: { renamed?: boolean; staleOnly?: boolean } = {},
): Promise<number> {
  const ids = uniqueSafeIds(seriesIds);
  if (ids.length === 0) return 0;

  const rows = await readSeriesRows(
    executor,
    ids.sort((a, b) => a - b),
  );
  const eligible = rows.filter((row) => {
    if (row.source === 'embedded') return options.renamed === true;
    return row.source === 'auto' && (!options.staleOnly || row.version === null || row.version < SORT_TEXT_RULES_VERSION);
  });
  if (eligible.length === 0) return 0;
  const languages = await readSeriesMemberLanguages(
    executor,
    eligible.map((row) => Number(row.id)),
  );

  const updates: SeriesSortUpdate[] = [];
  for (const row of eligible) {
    const generated = clean(generateSeriesSortName(row.name, languages.get(Number(row.id)) ?? []), SERIES_SORT_NAME_MAX_LENGTH) ?? row.name;
    if (row.source === 'auto' && row.version === SORT_TEXT_RULES_VERSION && row.sort_name === generated) continue;
    updates.push({ current: row, sortName: generated });
  }
  return writeSeriesSortUpdates(executor, updates);
}

/** {@link refreshSeriesSortNames} for every series the books belong to. */
export async function refreshSeriesSortNamesForBooks(executor: SortTextExecutor, bookIds: readonly number[]): Promise<number> {
  const seriesIds = new Set<number>();
  for (const part of chunked(uniqueSafeIds(bookIds))) {
    const result = await executor.execute<{ series_id: number }>(sql`
      SELECT DISTINCT series_id FROM book_series_memberships WHERE book_id = ANY(${intArray(part)})
    `);
    for (const row of result.rows) seriesIds.add(Number(row.series_id));
  }
  return refreshSeriesSortNames(executor, [...seriesIds]);
}

/** Sets a manual Sort Name, or returns the series to an automatic one when the value is blank or null. */
export async function setSeriesSortNameOverride(executor: SortTextExecutor, seriesId: number, value: string | null | undefined): Promise<void> {
  const text = clean(value, SERIES_SORT_NAME_MAX_LENGTH);
  if (text === null) {
    await executor.execute(sql`
      UPDATE book_series
      SET sort_name = NULL, sort_name_source = 'auto', sort_name_rules_version = NULL
      WHERE id = ${seriesId}
    `);
    await refreshSeriesSortNames(executor, [seriesId]);
    return;
  }
  await executor.execute(sql`
    UPDATE book_series
    SET sort_name = ${text}, sort_name_source = 'manual', sort_name_rules_version = NULL
    WHERE id = ${seriesId}
  `);
}

/** A manual Sort Name outlives a rename that moves its series onto a new row; nothing else is carried over. */
export async function carryManualSeriesSortName(executor: SortTextExecutor, fromSeriesId: number, toSeriesId: number): Promise<void> {
  await executor.execute(sql`
    UPDATE book_series target
    SET sort_name = source.sort_name, sort_name_source = 'manual', sort_name_rules_version = NULL
    FROM book_series source
    WHERE source.id = ${fromSeriesId} AND target.id = ${toSeriesId}
      AND source.sort_name_source = 'manual' AND target.sort_name_source = 'auto'
  `);
}

export type EmbeddedSeriesSortName = { seriesId: number; sortName: string | null | undefined };

/** The series counterpart of {@link applyEmbeddedSortTitles}, for libraries that carry a series sort name. */
export async function applyEmbeddedSeriesSortNames(executor: SortTextExecutor, entries: readonly EmbeddedSeriesSortName[]): Promise<number> {
  const wanted = new Map<number, string>();
  for (const entry of entries) {
    const text = clean(entry.sortName, SERIES_SORT_NAME_MAX_LENGTH);
    if (text !== null && Number.isSafeInteger(entry.seriesId)) wanted.set(entry.seriesId, text);
  }
  if (wanted.size === 0) return 0;

  let written = 0;
  for (const part of chunked([...wanted], 200)) {
    const values = sql.join(
      part.map(([id, value]) => sql`(${id}::int, ${value}::varchar)`),
      sql`, `,
    );
    const result = await executor.execute(sql`
      UPDATE book_series bs
      SET sort_name = v.sort_name, sort_name_source = 'embedded', sort_name_rules_version = NULL
      FROM (VALUES ${values}) AS v(id, sort_name)
      WHERE bs.id = v.id AND bs.sort_name_source IN ('auto', 'embedded')
        AND (bs.sort_name_source = 'auto' OR bs.sort_name IS DISTINCT FROM v.sort_name)
    `);
    written += rowCount(result);
  }
  return written;
}

/** Whether any automatic Sort Name is missing or was generated by older rules. */
export async function hasStaleSeriesSortNames(executor: SortTextExecutor): Promise<boolean> {
  const result = await executor.execute<{ found: boolean }>(sql`
    SELECT EXISTS (
      SELECT 1 FROM book_series
      WHERE sort_name_source = 'auto' AND (sort_name_rules_version IS NULL OR sort_name_rules_version < ${SORT_TEXT_RULES_VERSION})
    ) AS found
  `);
  return Boolean(result.rows[0]?.found);
}

/** Rebuilds the next batch of stale automatic Sort Names after `afterSeriesId`. `lastSeriesId` is null when nothing is left. */
export async function rebuildSeriesSortNameBatch(
  executor: SortTextExecutor,
  afterSeriesId: number,
  limit: number,
): Promise<{ lastSeriesId: number | null; written: number }> {
  const result = await executor.execute<{ id: number }>(sql`
    SELECT id FROM book_series
    WHERE id > ${afterSeriesId}
      AND sort_name_source = 'auto'
      AND (sort_name_rules_version IS NULL OR sort_name_rules_version < ${SORT_TEXT_RULES_VERSION})
    ORDER BY id
    LIMIT ${limit}
  `);
  const ids = result.rows.map((row) => Number(row.id));
  if (ids.length === 0) return { lastSeriesId: null, written: 0 };
  const written = await refreshSeriesSortNames(executor, ids, { staleOnly: true });
  return { lastSeriesId: ids[ids.length - 1]!, written };
}

/** What the editors show beside a Sort Title: the language an automatic value was generated by, when that language has rules. */
export function sortTitleGenerationLanguage(source: SortTextSource, language: string | null | undefined): string | null {
  return source === 'auto' ? sortRulesLanguageWithRules(language) : null;
}

/** The generation language of a series' automatic Sort Name, given its members' languages. */
export function seriesSortGenerationLanguage(source: SortTextSource, memberLanguages: Iterable<SeriesMemberLanguage>): string | null {
  if (source !== 'auto') return null;
  const winner = seriesSortRulesLanguage(memberLanguages);
  return winner === null ? null : sortRulesLanguageWithRules(winner);
}
