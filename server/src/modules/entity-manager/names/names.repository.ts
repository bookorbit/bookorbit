import { Inject, Injectable } from '@nestjs/common';
import { getTableColumns, sql, type SQL } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { PgTable } from 'drizzle-orm/pg-core';

import { NAMES_MAX_PAGE_SIZE, type EntityType, type NameId } from '@bookorbit/types';
import { normalizeMetadataTextKey, normalizeMetadataTextKeySql } from '../../../common/utils/metadata-text-normalize.utils';
import { titleOrderColumns } from '../../../common/utils/title-order-sql.utils';
import { DB } from '../../../db';
import { refreshSortTitlesForBooks } from '../../../db/book-sort-title';
import { refreshPrimaryAuthorSortNamesForAuthors, refreshPrimaryAuthorSortNamesForBooks } from '../../../db/book-author-sort-key';
import * as schema from '../../../db/schema';
import {
  authors,
  bookAuthors,
  bookGenres,
  bookNarrators,
  books,
  bookSeries,
  bookSeriesMemberships,
  bookTags,
  genres,
  narrators,
  tags,
  userContentFilterGenres,
  userContentFilterTags,
} from '../../../db/schema';
import { buildEntityBookScopeClauses } from '../strategies/entity-book-scope';
import type { EntityBookScope } from '../strategies/entity-strategy.interface';

type Db = NodePgDatabase<typeof schema>;
type Row = Record<string, unknown>;

interface StoredKind {
  table: PgTable;
  tableName: string;
  relation: PgTable;
  relationName: string;
  relationKey: string;
  filters?: { table: PgTable; name: string; key: string };
}

const STORED: Partial<Record<EntityType, StoredKind>> = {
  author: { table: authors, tableName: 'authors', relation: bookAuthors, relationName: 'book_authors', relationKey: 'author_id' },
  narrator: { table: narrators, tableName: 'narrators', relation: bookNarrators, relationName: 'book_narrators', relationKey: 'narrator_id' },
  genre: {
    table: genres,
    tableName: 'genres',
    relation: bookGenres,
    relationName: 'book_genres',
    relationKey: 'genre_id',
    filters: { table: userContentFilterGenres, name: 'user_content_filter_genres', key: 'genre_id' },
  },
  tag: {
    table: tags,
    tableName: 'tags',
    relation: bookTags,
    relationName: 'book_tags',
    relationKey: 'tag_id',
    filters: { table: userContentFilterTags, name: 'user_content_filter_tags', key: 'tag_id' },
  },
  series: {
    table: bookSeries,
    tableName: 'book_series',
    relation: bookSeriesMemberships,
    relationName: 'book_series_memberships',
    relationKey: 'series_id',
  },
};

const VALUE_COLUMNS: Partial<Record<EntityType, string>> = { publisher: 'publisher', language: 'language' };

export interface NameRecord {
  id: NameId;
  name: string;
  /** The name without accents, in lower case, for searching. */
  fold: string;
  bookCount: number;
  sortName: string | null;
  hasPhoto: boolean;
  /** Names of different groups never match each other: a magazine is not the book series of the same name. */
  group: string;
}

export interface StoredNameSnapshot {
  target: Row;
  /** The kept name as the merge left it, so an undo leaves alone what was changed since. */
  targetAfter?: Row;
  sources: Row[];
  /** The rows that tied the source names to books. For series, every membership of the books that change. */
  relations: Row[];
  /** The books that had the target before, among those that change. */
  targetBookIds: number[];
  filters: Row[];
  targetFilters: Row[];
  apart: Row[];
}

/** What a split is about to change. */
export interface NameBeforeSplit {
  source: Row;
  /**
   * What ties its books to it, and to the names that take its place where they had those already. For
   * authors, every author of these books: a split moves the others along.
   */
  relations: Row[];
  filters: Row[];
  apart: Row[];
}

export interface SplitNameSnapshot extends NameBeforeSplit {
  /** The names that took its place, and whether the split made them. */
  pieces: { id: number; created: boolean }[];
}

export interface KeptApartRow {
  kind: EntityType;
  idA: string;
  idB: string;
  nameA: string;
  nameB: string;
  since: Date | string;
}

const ids = (values: readonly NameId[]): SQL => sql`${sql.param(values.map(Number))}::int[]`;
const texts = (values: readonly NameId[]): SQL => sql`${sql.param(values.map(String))}::text[]`;

function insertableColumns(table: PgTable): SQL {
  const names = Object.values(getTableColumns(table))
    .filter((column) => !column.generated)
    .map((column) => sql.identifier(column.name));
  return sql.join(names, sql`, `);
}

const nameOrder = new Intl.Collator('en');
/** The database may skip over signs and put "A.J. Wills" between "Aisling" and "Alaina". Here initials come first. */
const byName = (a: NameRecord, b: NameRecord): number => nameOrder.compare(a.name, b.name) || (a.id < b.id ? -1 : 1);

@Injectable()
export class NamesRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  transaction<T>(run: (tx: Db) => Promise<T>): Promise<T> {
    return this.db.transaction((tx) => run(tx as unknown as Db));
  }

  /** The search term as `NameRecord.fold` holds names. */
  async fold(text: string): Promise<string> {
    const result = await this.db.execute<{ fold: string }>(sql`SELECT lower(public.bookorbit_unaccent(${text})) AS fold`);
    return result.rows[0]?.fold ?? text.toLowerCase();
  }

  /** Every name of a kind the scope can see, in the order lists show them. A name without any book is everyone's to see. */
  async listNames(kind: EntityType, scope: EntityBookScope): Promise<NameRecord[]> {
    const column = VALUE_COLUMNS[kind];
    if (column) {
      const value = sql.raw(`book_metadata.${column}`);
      const rows = await this.db.execute<{ name: string; fold: string; bookCount: number }>(sql`
        SELECT ${value} AS name, lower(public.bookorbit_unaccent(${value})) AS fold, count(*)::int AS "bookCount"
        FROM book_metadata
        JOIN ${books} ON ${books.id} = book_metadata.book_id
        WHERE ${this.scoped(scope)} AND ${value} IS NOT NULL AND ${value} <> ''
        GROUP BY ${value}
      `);
      return rows.rows.map((row) => ({ ...row, id: row.name, sortName: null, hasPhoto: false, group: '' })).sort(byName);
    }

    const spec = this.stored(kind);
    const table = sql.raw(spec.tableName);
    const extra =
      kind === 'author'
        ? sql`e.sort_name AS "sortName", e.has_photo AS "hasPhoto", '' AS "group"`
        : kind === 'series'
          ? sql`NULL AS "sortName", false AS "hasPhoto", e.kind AS "group"`
          : sql`NULL AS "sortName", false AS "hasPhoto", '' AS "group"`;
    const order = kind === 'series' ? sql`ORDER BY (e.${sql.raw(titleOrderColumns(scope.titleOrder).seriesKey)} COLLATE "C"), e.id` : sql``;
    const rows = await this.db.execute<NameRecord & Row>(sql`
      WITH visible AS (${this.visibleNames(spec, scope)})
      SELECT e.id, e.name, lower(public.bookorbit_unaccent(e.name)) AS fold, COALESCE(visible.total, 0)::int AS "bookCount", ${extra}
      FROM ${table} e
      LEFT JOIN visible ON visible.id = e.id
      WHERE ${this.nameIsVisible(spec)}
      ${order}
    `);
    return kind === 'series' ? rows.rows : rows.rows.sort(byName);
  }

  async countNames(kind: EntityType, scope: EntityBookScope): Promise<number> {
    const column = VALUE_COLUMNS[kind];
    if (column) {
      const value = sql.raw(`book_metadata.${column}`);
      const rows = await this.db.execute<{ total: number }>(sql`
        SELECT count(DISTINCT ${value})::int AS total
        FROM book_metadata
        JOIN ${books} ON ${books.id} = book_metadata.book_id
        WHERE ${this.scoped(scope)} AND ${value} <> ''
      `);
      return rows.rows[0]?.total ?? 0;
    }
    const spec = this.stored(kind);
    const rows = await this.db.execute<{ total: number }>(sql`
      WITH visible AS (${this.visibleNames(spec, scope)})
      SELECT count(*)::int AS total
      FROM ${sql.raw(spec.tableName)} e
      LEFT JOIN visible ON visible.id = e.id
      WHERE ${this.nameIsVisible(spec)}
    `);
    return rows.rows[0]?.total ?? 0;
  }

  /** Which books carry which of the names, among the books the scope can see. */
  async findBookLinks(kind: EntityType, nameIds: readonly NameId[], scope: EntityBookScope): Promise<{ nameId: NameId; bookId: number }[]> {
    if (nameIds.length === 0) return [];
    const column = VALUE_COLUMNS[kind];
    if (column) {
      const value = sql.raw(`book_metadata.${column}`);
      const rows = await this.db.execute<{ nameId: string; bookId: number }>(sql`
        SELECT ${value} AS "nameId", ${books.id} AS "bookId"
        FROM book_metadata JOIN ${books} ON ${books.id} = book_metadata.book_id
        WHERE ${value} = ANY(${texts(nameIds)}) AND ${this.scoped(scope)}
      `);
      return rows.rows;
    }
    const spec = this.stored(kind);
    const key = sql.raw(`r.${spec.relationKey}`);
    const rows = await this.db.execute<{ nameId: number; bookId: number }>(sql`
      SELECT ${key} AS "nameId", ${books.id} AS "bookId"
      FROM ${sql.raw(spec.relationName)} r JOIN ${books} ON ${books.id} = r.book_id
      WHERE ${key} = ANY(${ids(nameIds)}) AND ${this.scoped(scope)}
    `);
    return rows.rows;
  }

  /** The newest books of a name, with the line that tells them apart: their author, or for a person their series. */
  async findBooks(
    kind: EntityType,
    nameId: NameId,
    scope: EntityBookScope,
    limit: number,
  ): Promise<{ id: number; title: string; detail: string | null }[]> {
    const column = VALUE_COLUMNS[kind];
    const spec = STORED[kind];
    const carries = column
      ? sql`${sql.raw(`book_metadata.${column}`)} = ${String(nameId)}`
      : sql`EXISTS (SELECT 1 FROM ${sql.raw(spec!.relationName)} r WHERE r.book_id = ${books.id} AND ${sql.raw(`r.${spec!.relationKey}`)} = ${Number(nameId)})`;
    const firstAuthor = sql`(SELECT a.name FROM book_authors ba JOIN authors a ON a.id = ba.author_id WHERE ba.book_id = ${books.id} ORDER BY ba.display_order, ba.author_id LIMIT 1)`;
    const detail = kind === 'author' ? sql`COALESCE(book_metadata.series_name, book_metadata.subtitle)` : firstAuthor;
    const rows = await this.db.execute<{ id: number; title: string | null; detail: string | null }>(sql`
      SELECT ${books.id} AS id, book_metadata.title AS title, ${detail} AS detail
      FROM ${books}
      LEFT JOIN book_metadata ON book_metadata.book_id = ${books.id}
      WHERE ${carries} AND ${this.scoped(scope)}
      ORDER BY ${books.addedAt} DESC, ${books.id} DESC
      LIMIT ${limit}
    `);
    return rows.rows.map((row) => ({ ...row, title: row.title ?? '' }));
  }

  /** The names that are used in a library outside the list, which a person who edits only those libraries must not change. */
  async findUsedOutside(kind: EntityType, nameIds: readonly NameId[], libraryIds: readonly number[]): Promise<Set<NameId>> {
    if (nameIds.length === 0 || VALUE_COLUMNS[kind]) return new Set();
    const spec = this.stored(kind);
    const key = sql.raw(`r.${spec.relationKey}`);
    const rows = await this.db.execute<{ id: number }>(sql`
      SELECT DISTINCT ${key} AS id
      FROM ${sql.raw(spec.relationName)} r JOIN ${books} ON ${books.id} = r.book_id
      WHERE ${key} = ANY(${ids(nameIds)}) AND NOT (${books.libraryId} = ANY(${ids(libraryIds)}))
    `);
    return new Set(rows.rows.map((row) => row.id));
  }

  /** Every stored name written like this one, capitals and spaces aside. */
  async findByName(kind: EntityType, name: string, group = ''): Promise<{ id: NameId; name: string }[]> {
    const key = normalizeMetadataTextKey(name);
    if (!key) return [];
    const column = VALUE_COLUMNS[kind];
    if (column) {
      const value = sql.raw(`book_metadata.${column}`);
      const rows = await this.db.execute<{ name: string }>(sql`
        SELECT DISTINCT ${value} AS name FROM book_metadata WHERE ${normalizeMetadataTextKeySql(value)} = ${key} LIMIT ${NAMES_MAX_PAGE_SIZE}
      `);
      return rows.rows.map((row) => ({ id: row.name, name: row.name }));
    }
    const spec = this.stored(kind);
    const rows = await this.db.execute<{ id: number; name: string }>(sql`
      SELECT e.id, e.name FROM ${sql.raw(spec.tableName)} e
      WHERE ${normalizeMetadataTextKeySql(sql`e.name`)} = ${key} ${kind === 'series' ? sql`AND e.kind = ${group || 'books'}` : sql``}
      ORDER BY e.id
      LIMIT ${NAMES_MAX_PAGE_SIZE}
    `);
    return rows.rows;
  }

  /** The same for a whole list of stored names, by the key of what was asked for. */
  async findByNames(kind: EntityType, names: readonly string[]): Promise<Map<string, { id: NameId; name: string }[]>> {
    const keys = [...new Set(names.map((name) => normalizeMetadataTextKey(name)).filter((key) => key !== null))];
    const found = new Map<string, { id: NameId; name: string }[]>();
    if (keys.length === 0) return found;
    const key = normalizeMetadataTextKeySql(sql`e.name`);
    const rows = await this.db.execute<{ id: number; name: string; key: string }>(sql`
      SELECT e.id, e.name, ${key} AS key FROM ${sql.raw(this.stored(kind).tableName)} e WHERE ${key} = ANY(${texts(keys)}) ORDER BY e.id
    `);
    for (const { id, name, key: asked } of rows.rows) found.set(asked, [...(found.get(asked) ?? []), { id, name }]);
    return found;
  }

  async findNamesById(kind: EntityType, nameIds: readonly NameId[]): Promise<Map<NameId, { id: NameId; name: string; group: string }>> {
    if (nameIds.length === 0) return new Map();
    if (VALUE_COLUMNS[kind]) return new Map(nameIds.map((id) => [id, { id, name: String(id), group: '' }]));
    const spec = this.stored(kind);
    const rows = await this.db.execute<{ id: number; name: string; group: string }>(sql`
      SELECT e.id, e.name, ${kind === 'series' ? sql`e.kind` : sql`''`} AS "group" FROM ${sql.raw(spec.tableName)} e WHERE e.id = ANY(${ids(nameIds)})
    `);
    return new Map(rows.rows.map((row) => [row.id, row]));
  }

  /** Removes names that no book and no content filter carries, checked again as they go. */
  async deleteUnused(kind: EntityType, nameIds: readonly NameId[], db: Db = this.db): Promise<number[]> {
    if (nameIds.length === 0 || VALUE_COLUMNS[kind]) return [];
    const spec = this.stored(kind);
    const filtered = spec.filters
      ? sql`AND NOT EXISTS (SELECT 1 FROM ${sql.raw(spec.filters.name)} f WHERE ${sql.raw(`f.${spec.filters.key}`)} = e.id)`
      : sql``;
    const rows = await db.execute<{ id: number }>(sql`
      DELETE FROM ${sql.raw(spec.tableName)} e
      WHERE e.id = ANY(${ids(nameIds)})
        AND NOT EXISTS (SELECT 1 FROM ${sql.raw(spec.relationName)} r WHERE ${sql.raw(`r.${spec.relationKey}`)} = e.id)
        ${filtered}
      RETURNING e.id
    `);
    return rows.rows.map((row) => row.id);
  }

  /** Genres and tags an account's content filter names. Deleting one would change what that account can see. */
  async findUsedInFilters(kind: EntityType, nameIds: readonly NameId[]): Promise<Set<NameId>> {
    const filters = STORED[kind]?.filters;
    if (!filters || nameIds.length === 0) return new Set();
    const key = sql.raw(filters.key);
    const rows = await this.db.execute<{ id: number }>(
      sql`SELECT DISTINCT ${key} AS id FROM ${sql.raw(filters.name)} WHERE ${key} = ANY(${ids(nameIds)})`,
    );
    return new Set(rows.rows.map((row) => row.id));
  }

  async isAnyBookOutside(bookIds: readonly number[], libraryIds: readonly number[]): Promise<boolean> {
    if (bookIds.length === 0) return false;
    const rows = await this.db.execute(sql`
      SELECT 1 FROM ${books} WHERE ${books.id} = ANY(${ids(bookIds)}) AND NOT (${books.libraryId} = ANY(${ids(libraryIds)})) LIMIT 1
    `);
    return rows.rows.length > 0;
  }

  /** Holds the name for the rest of the transaction. False when it is gone. */
  async lockName(kind: EntityType, id: number, tx: Db): Promise<boolean> {
    const rows = await tx.execute(sql`SELECT 1 FROM ${sql.raw(this.stored(kind).tableName)} WHERE id = ${id} FOR UPDATE`);
    return rows.rows.length > 0;
  }

  async readRow(kind: EntityType, id: number): Promise<Row | null> {
    const rows = await this.db.execute<{ row: Row }>(
      sql`SELECT to_jsonb(e) AS row FROM ${sql.raw(this.stored(kind).tableName)} e WHERE e.id = ${id}`,
    );
    return rows.rows[0]?.row ?? null;
  }

  /** Pairs that were told apart, of every kind, for those whose names the scope can see. */
  async findKeptApart(scope: EntityBookScope, foldedSearch: string, limit: number, offset: number): Promise<{ rows: KeptApartRow[]; total: number }> {
    const parts = (Object.entries(STORED) as [EntityType, StoredKind][]).map(([kind, spec]) => {
      const table = sql.raw(spec.tableName);
      const seen = (alias: string) => {
        const links = sql`FROM ${sql.raw(spec.relationName)} r JOIN ${books} ON ${books.id} = r.book_id WHERE ${sql.raw(`r.${spec.relationKey} = ${alias}.id`)}`;
        return sql`(EXISTS (SELECT 1 ${links} AND ${this.scoped(scope)}) OR NOT EXISTS (SELECT 1 ${links}))`;
      };
      return sql`
        SELECT d.entity_type AS kind, a.id::text AS "idA", b.id::text AS "idB", a.name AS "nameA", b.name AS "nameB", d.dismissed_at AS since
        FROM dismissed_duplicate_pairs d
        JOIN ${table} a ON a.id = d.entity_id_a
        JOIN ${table} b ON b.id = d.entity_id_b
        WHERE d.entity_type = ${kind} AND ${seen('a')} AND ${seen('b')}
      `;
    });
    for (const [kind, column] of Object.entries(VALUE_COLUMNS)) {
      const seen = (value: string) =>
        sql`EXISTS (SELECT 1 FROM book_metadata JOIN ${books} ON ${books.id} = book_metadata.book_id WHERE ${sql.raw(`book_metadata.${column} = d.${value}`)} AND ${this.scoped(scope)})`;
      parts.push(sql`
        SELECT d.entity_type, d.value_a, d.value_b, d.value_a, d.value_b, d.dismissed_at
        FROM dismissed_inline_duplicate_pairs d
        WHERE d.entity_type = ${kind} AND ${seen('value_a')} AND ${seen('value_b')}
      `);
    }
    const matches = foldedSearch
      ? sql`WHERE strpos(lower(public.bookorbit_unaccent(pairs."nameA")), ${foldedSearch}) > 0 OR strpos(lower(public.bookorbit_unaccent(pairs."nameB")), ${foldedSearch}) > 0`
      : sql``;
    const result = await this.db.execute<KeptApartRow & { total: number } & Row>(sql`
      SELECT pairs.*, count(*) OVER ()::int AS total
      FROM (${sql.join(parts, sql` UNION ALL `)}) pairs
      ${matches}
      ORDER BY pairs.since DESC, pairs."nameA", pairs."nameB"
      LIMIT ${limit} OFFSET ${offset}
    `);
    return { rows: result.rows, total: result.rows[0]?.total ?? 0 };
  }

  /** Reads what a merge is about to take away. */
  async captureStored(kind: EntityType, targetId: number, sourceIds: readonly number[]): Promise<StoredNameSnapshot | null> {
    const spec = this.stored(kind);
    const table = sql.raw(spec.tableName);
    const relation = sql.raw(spec.relationName);
    const key = sql.raw(`r.${spec.relationKey}`);
    const sources = ids(sourceIds);
    const changed = sql`(SELECT r.book_id FROM ${relation} r WHERE ${key} = ANY(${sources}))`;

    const rowsOf = async (query: SQL): Promise<Row[]> => (await this.db.execute<{ row: Row }>(query)).rows.map(({ row }) => row);
    const [names, relations, targetBooks, filters, targetFilters, apart] = await Promise.all([
      rowsOf(sql`SELECT to_jsonb(e) AS row FROM ${table} e WHERE e.id = ${targetId} OR e.id = ANY(${sources})`),
      rowsOf(
        kind === 'series'
          ? sql`SELECT to_jsonb(r) AS row FROM ${relation} r WHERE r.book_id IN ${changed}`
          : sql`SELECT to_jsonb(r) AS row FROM ${relation} r WHERE ${key} = ANY(${sources})`,
      ),
      this.db.execute<{ bookId: number }>(
        sql`SELECT r.book_id AS "bookId" FROM ${relation} r WHERE ${key} = ${targetId} AND r.book_id IN ${changed}`,
      ),
      spec.filters
        ? rowsOf(sql`SELECT to_jsonb(f) AS row FROM ${sql.raw(spec.filters.name)} f WHERE ${sql.raw(`f.${spec.filters.key}`)} = ANY(${sources})`)
        : [],
      spec.filters
        ? rowsOf(sql`SELECT to_jsonb(f) AS row FROM ${sql.raw(spec.filters.name)} f WHERE ${sql.raw(`f.${spec.filters.key}`)} = ${targetId}`)
        : [],
      rowsOf(sql`
        SELECT to_jsonb(d) AS row FROM dismissed_duplicate_pairs d
        WHERE d.entity_type = ${kind} AND (d.entity_id_a = ANY(${sources}) OR d.entity_id_b = ANY(${sources}))
      `),
    ]);
    const target = names.find((row) => row.id === targetId);
    if (!target) return null;
    return {
      target,
      sources: names.filter((row) => row.id !== targetId),
      relations,
      targetBookIds: targetBooks.rows.map((row) => row.bookId),
      filters,
      targetFilters,
      apart,
    };
  }

  /**
   * Puts back the names a merge took away. A name that has come back by itself in the meantime, say
   * from an import, is used as it is. Returns the books that changed.
   */
  async restoreStored(kind: Exclude<EntityType, 'series'>, targetId: number, snapshot: StoredNameSnapshot, tx: Db): Promise<number[]> {
    const spec = this.stored(kind);
    const idMap = await this.restoreNames(kind, snapshot, tx);
    const key = spec.relationKey;
    const relations = snapshot.relations.map((row) => ({ ...row, [key]: idMap.get(Number(row[key])) })).filter((row) => row[key] !== undefined);
    const bookIds = [...new Set(relations.map((row) => Number((row as Row).book_id)))];

    if (relations.length > 0) {
      const columns = insertableColumns(spec.relation);
      await tx.execute(sql`
        INSERT INTO ${sql.raw(spec.relationName)} (${columns})
        SELECT ${columns} FROM jsonb_populate_recordset(NULL::${sql.raw(spec.relationName)}, ${JSON.stringify(relations)}::jsonb) kept
        WHERE EXISTS (SELECT 1 FROM ${books} WHERE ${books.id} = kept.book_id)
        ON CONFLICT DO NOTHING
      `);
      const had = new Set(snapshot.targetBookIds);
      await tx.execute(sql`
        DELETE FROM ${sql.raw(spec.relationName)}
        WHERE ${sql.raw(key)} = ${targetId} AND book_id = ANY(${ids(bookIds.filter((bookId) => !had.has(bookId)))})
      `);
    }
    await this.restoreFilters(spec, targetId, snapshot, idMap, tx);
    if (kind === 'author') {
      await refreshPrimaryAuthorSortNamesForBooks(tx, bookIds);
      await refreshPrimaryAuthorSortNamesForAuthors(tx, [targetId]);
    }
    return bookIds;
  }

  /** The same for series, whose rows also carry a place among the book's other series. */
  async restoreSeries(targetId: number, snapshot: StoredNameSnapshot, tx: Db): Promise<number[]> {
    const spec = this.stored('series');
    const idMap = await this.restoreNames('series', snapshot, tx);
    const merged = [targetId, ...idMap.values()];
    const bookIds = [...new Set(snapshot.relations.map((row) => Number(row.book_id)))];
    if (bookIds.length === 0) return [];
    const rows = snapshot.relations
      .map((row) => ({ ...row, series_id: idMap.get(Number(row.series_id)) ?? Number(row.series_id) }))
      .filter((row) => merged.includes(row.series_id));
    const columns = insertableColumns(spec.relation);
    await tx.execute(sql`DELETE FROM book_series_memberships WHERE book_id = ANY(${ids(bookIds)}) AND series_id = ANY(${ids(merged)})`);
    // Moved out of the way first: a book holds each place only once, and other series may have closed the gap.
    await tx.execute(sql`UPDATE book_series_memberships SET display_order = display_order + 100000 WHERE book_id = ANY(${ids(bookIds)})`);
    await tx.execute(sql`
      INSERT INTO book_series_memberships (${columns})
      SELECT ${columns} FROM jsonb_populate_recordset(NULL::book_series_memberships, ${JSON.stringify(rows)}::jsonb) kept
      WHERE EXISTS (SELECT 1 FROM ${books} WHERE ${books.id} = kept.book_id)
      ON CONFLICT DO NOTHING
    `);
    // The merge closed the gap it left, so the book's other series go back to the places they had.
    await tx.execute(sql`
      UPDATE book_series_memberships membership SET display_order = kept.display_order
      FROM jsonb_populate_recordset(NULL::book_series_memberships, ${JSON.stringify(snapshot.relations)}::jsonb) kept
      WHERE membership.book_id = kept.book_id AND membership.series_id = kept.series_id AND NOT (membership.series_id = ANY(${ids(merged)}))
    `);
    return bookIds;
  }

  async captureSplit(kind: EntityType, id: number, pieceIds: readonly number[]): Promise<NameBeforeSplit | null> {
    const spec = this.stored(kind);
    const key = sql.raw(`r.${spec.relationKey}`);
    const taking = ids([id, ...pieceIds]);
    const ofBooks = kind === 'author' ? sql`` : sql`AND ${key} = ANY(${taking})`;
    const rowsOf = async (query: SQL): Promise<Row[]> => (await this.db.execute<{ row: Row }>(query)).rows.map(({ row }) => row);
    const relation = sql.raw(spec.relationName);
    const [source, relations, filters, apart] = await Promise.all([
      this.readRow(kind, id),
      rowsOf(sql`
        SELECT to_jsonb(r) AS row FROM ${relation} r
        WHERE r.book_id IN (SELECT own.book_id FROM ${relation} own WHERE ${sql.raw(`own.${spec.relationKey}`)} = ${id}) ${ofBooks}
      `),
      spec.filters
        ? rowsOf(sql`SELECT to_jsonb(f) AS row FROM ${sql.raw(spec.filters.name)} f WHERE ${sql.raw(`f.${spec.filters.key}`)} = ANY(${taking})`)
        : [],
      rowsOf(sql`
        SELECT to_jsonb(d) AS row FROM dismissed_duplicate_pairs d
        WHERE d.entity_type = ${kind} AND (d.entity_id_a = ${id} OR d.entity_id_b = ${id})
      `),
    ]);
    return source && { source, relations, filters, apart };
  }

  /**
   * Puts a split name back on its books and takes off the names that took its place, except where they
   * were before. The ones the split made go when nothing else uses them by now. Null when none of them
   * is left, so there is no telling what became of the split.
   */
  async restoreSplit(kind: EntityType, snapshot: SplitNameSnapshot, tx: Db): Promise<{ bookIds: number[]; removedIds: number[] } | null> {
    const spec = this.stored(kind);
    const pieceIds = ids(snapshot.pieces.map((piece) => piece.id));
    const present = await tx.execute(sql`SELECT 1 FROM ${sql.raw(spec.tableName)} WHERE id = ANY(${pieceIds}) FOR UPDATE`);
    if (present.rows.length === 0) return null;

    const idMap = await this.restoreSources(kind, [snapshot.source], snapshot.apart, tx);
    const sourceId = Number(snapshot.source.id);
    const id = idMap.get(sourceId);
    if (id === undefined) return null;

    const relation = sql.raw(spec.relationName);
    const key = sql.raw(spec.relationKey);
    const own = snapshot.relations.filter((row) => Number(row[spec.relationKey]) === sourceId).map((row) => ({ ...row, [spec.relationKey]: id }));
    const bookIds = own.map((row) => Number((row as Row).book_id));
    if (own.length > 0) {
      const was = sql`jsonb_populate_recordset(NULL::${relation}, ${JSON.stringify(snapshot.relations)}::jsonb) was`;
      await tx.execute(sql`
        DELETE FROM ${relation} r WHERE r.book_id = ANY(${ids(bookIds)}) AND r.${key} = ANY(${pieceIds})
          AND NOT EXISTS (SELECT 1 FROM ${was} WHERE was.book_id = r.book_id AND was.${key} = r.${key})
      `);
      const columns = insertableColumns(spec.relation);
      await tx.execute(sql`
        INSERT INTO ${relation} (${columns})
        SELECT ${columns} FROM jsonb_populate_recordset(NULL::${relation}, ${JSON.stringify(own)}::jsonb) kept
        WHERE EXISTS (SELECT 1 FROM ${books} WHERE ${books.id} = kept.book_id)
        ON CONFLICT DO NOTHING
      `);
      if (kind === 'author') {
        await tx.execute(sql`
          UPDATE book_authors r SET display_order = was.display_order FROM ${was}
          WHERE r.book_id = was.book_id AND r.author_id = was.author_id AND r.display_order <> was.display_order
        `);
      }
    }
    await this.restoreSplitFilters(spec, snapshot, id, tx);
    const removedIds = await this.deleteUnused(
      kind,
      snapshot.pieces.filter((piece) => piece.created).map((piece) => piece.id),
      tx,
    );
    if (kind === 'author') await refreshPrimaryAuthorSortNamesForBooks(tx, bookIds);
    return { bookIds, removedIds };
  }

  async captureValues(kind: EntityType, values: readonly string[], libraryIds: readonly number[]): Promise<{ value: string; bookIds: number[] }[]> {
    const column = sql.raw(`book_metadata.${VALUE_COLUMNS[kind]}`);
    const rows = await this.db.execute<{ value: string; bookIds: number[] }>(sql`
      SELECT ${column} AS value, array_agg(${books.id}) AS "bookIds"
      FROM book_metadata JOIN ${books} ON ${books.id} = book_metadata.book_id
      WHERE ${column} = ANY(${texts(values)}) AND ${books.libraryId} = ANY(${ids(libraryIds)})
      GROUP BY ${column}
    `);
    return rows.rows;
  }

  /** Gives books their value back, where nobody has changed it since. */
  async restoreValues(
    kind: EntityType,
    current: string,
    values: readonly { value: string; bookIds: number[] }[],
    libraryIds: readonly number[],
    tx: Db,
  ): Promise<number[]> {
    const column = sql.raw(VALUE_COLUMNS[kind]!);
    const changed: number[] = [];
    for (const { value, bookIds } of values) {
      const rows = await tx.execute<{ bookId: number }>(sql`
        UPDATE book_metadata SET ${column} = ${value}, updated_at = now()
        WHERE book_id IN (SELECT ${books.id} FROM ${books} WHERE ${books.id} = ANY(${ids(bookIds)}) AND ${books.libraryId} = ANY(${ids(libraryIds)}))
          AND ${column} = ${current}
        RETURNING book_id AS "bookId"
      `);
      changed.push(...rows.rows.map((row) => row.bookId));
    }
    if (kind === 'language') await refreshSortTitlesForBooks(tx, changed, undefined, { languageChanged: true });
    return changed;
  }

  private async restoreNames(kind: EntityType, snapshot: StoredNameSnapshot, tx: Db): Promise<Map<number, number>> {
    await this.restoreKeptName(this.stored(kind), snapshot, tx);
    return this.restoreSources(kind, snapshot.sources, snapshot.apart, tx);
  }

  /** Brings names back, each under its old id where that name has not come back by itself. */
  private async restoreSources(kind: EntityType, sources: Row[], apartRows: Row[], tx: Db): Promise<Map<number, number>> {
    const spec = this.stored(kind);
    const table = sql.raw(spec.tableName);
    const known = kind === 'series' ? 'normalized_name' : 'name';
    const rows = await tx.execute<{ id: number; known: string; group: string }>(sql`
      SELECT id, ${sql.raw(known)} AS known, ${kind === 'series' ? sql`kind` : sql`''`} AS "group"
      FROM ${table} WHERE ${sql.raw(known)} = ANY(${texts(sources.map((row) => String(row[known])))})
    `);
    const groupOf = (row: Row) => (kind === 'series' ? String(row.kind) : '');
    const idMap = new Map<number, number>();
    const missing: Row[] = [];
    for (const source of sources) {
      const back = rows.rows.find((row) => row.known === source[known] && row.group === groupOf(source));
      if (back) idMap.set(Number(source.id), back.id);
      else missing.push(source);
    }
    if (missing.length > 0) {
      const columns = insertableColumns(spec.table);
      const inserted = await tx.execute<{ id: number }>(sql`
        INSERT INTO ${table} (${columns})
        SELECT ${columns} FROM jsonb_populate_recordset(NULL::${table}, ${JSON.stringify(missing)}::jsonb)
        ON CONFLICT DO NOTHING
        RETURNING id
      `);
      for (const { id } of inserted.rows) idMap.set(id, id);
    }
    if (apartRows.length > 0) {
      const apart = insertableColumns(schema.dismissedDuplicatePairs);
      await tx.execute(sql`
        INSERT INTO dismissed_duplicate_pairs (${apart})
        SELECT ${apart} FROM jsonb_populate_recordset(NULL::dismissed_duplicate_pairs, ${JSON.stringify(apartRows)}::jsonb)
        ON CONFLICT DO NOTHING
      `);
    }
    return idMap;
  }

  /** Gives the kept name back only what the merge itself changed on it. */
  private async restoreKeptName(spec: StoredKind, snapshot: StoredNameSnapshot, tx: Db): Promise<void> {
    const { target, targetAfter } = snapshot;
    if (!targetAfter) return;
    const table = sql.raw(spec.tableName);
    const [current] = (await tx.execute<{ row: Row }>(sql`SELECT to_jsonb(e) AS row FROM ${table} e WHERE e.id = ${target.id} FOR UPDATE`)).rows;
    if (!current) return;
    const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
    const columns = Object.values(getTableColumns(spec.table))
      .filter((column) => !column.generated)
      .map((column) => column.name)
      .filter((name) => name !== 'updated_at' && !same(target[name], targetAfter[name]) && same(current.row[name], targetAfter[name]));
    if (columns.length === 0) return;
    const assignments = columns.map((name) => sql`${sql.identifier(name)} = was.${sql.identifier(name)}`);
    await tx.execute(sql`
      UPDATE ${table} e SET ${sql.join(assignments, sql`, `)}
      FROM jsonb_populate_record(NULL::${table}, ${JSON.stringify(target)}::jsonb) was
      WHERE e.id = ${target.id}
    `);
  }

  /** What an account may see hangs on these rows, so an undo puts them back exactly. */
  private async restoreFilters(spec: StoredKind, targetId: number, snapshot: StoredNameSnapshot, idMap: Map<number, number>, tx: Db): Promise<void> {
    if (!spec.filters || snapshot.filters.length === 0) return;
    const { key, name, table } = spec.filters;
    const columns = insertableColumns(table);
    const rows = snapshot.filters.map((row) => ({ ...row, [key]: idMap.get(Number(row[key])) })).filter((row) => row[key] !== undefined);
    await tx.execute(sql`
      INSERT INTO ${sql.raw(name)} (${columns})
      SELECT ${columns} FROM jsonb_populate_recordset(NULL::${sql.raw(name)}, ${JSON.stringify(rows)}::jsonb) kept
      WHERE EXISTS (SELECT 1 FROM users WHERE users.id = kept.user_id)
      ON CONFLICT DO NOTHING
    `);
    const had = new Set(snapshot.targetFilters.map((row) => `${String(row.user_id)}:${String(row.filter_type)}`));
    for (const row of snapshot.filters as Row[]) {
      if (had.has(`${String(row.user_id)}:${String(row.filter_type)}`)) continue;
      await tx.execute(
        sql`DELETE FROM ${sql.raw(name)} WHERE user_id = ${row.user_id} AND filter_type::text = ${row.filter_type} AND ${sql.raw(key)} = ${targetId}`,
      );
    }
  }

  /** The split handed the filters of the name on to those that took its place. Those that had one before keep it. */
  private async restoreSplitFilters(spec: StoredKind, snapshot: SplitNameSnapshot, id: number, tx: Db): Promise<void> {
    if (!spec.filters) return;
    const { key: column, table } = spec.filters;
    const own = snapshot.filters.filter((row) => Number(row[column]) === Number(snapshot.source.id));
    if (own.length === 0) return;
    const name = sql.raw(spec.filters.name);
    const key = sql.raw(column);
    const was = sql`jsonb_populate_recordset(NULL::${name}, ${JSON.stringify(snapshot.filters)}::jsonb) was`;
    await tx.execute(sql`
      DELETE FROM ${name} f WHERE f.${key} = ANY(${ids(snapshot.pieces.map((piece) => piece.id))})
        AND EXISTS (SELECT 1 FROM ${was} WHERE was.user_id = f.user_id AND was.filter_type = f.filter_type AND was.${key} = ${Number(snapshot.source.id)})
        AND NOT EXISTS (SELECT 1 FROM ${was} WHERE was.user_id = f.user_id AND was.filter_type = f.filter_type AND was.${key} = f.${key})
    `);
    const columns = insertableColumns(table);
    await tx.execute(sql`
      INSERT INTO ${name} (${columns})
      SELECT ${columns} FROM jsonb_populate_recordset(NULL::${name}, ${JSON.stringify(own.map((row) => ({ ...row, [column]: id })))}::jsonb) kept
      WHERE EXISTS (SELECT 1 FROM users WHERE users.id = kept.user_id)
      ON CONFLICT DO NOTHING
    `);
  }

  private stored(kind: EntityType): StoredKind {
    return STORED[kind]!;
  }

  private scoped(scope: EntityBookScope): SQL {
    return sql.join(buildEntityBookScopeClauses(this.db, scope), sql` AND `);
  }

  private visibleNames(spec: StoredKind, scope: EntityBookScope): SQL {
    const key = sql.raw(`r.${spec.relationKey}`);
    return sql`
      SELECT ${key} AS id, count(*)::int AS total
      FROM ${sql.raw(spec.relationName)} r JOIN ${books} ON ${books.id} = r.book_id
      WHERE ${this.scoped(scope)}
      GROUP BY ${key}
    `;
  }

  private nameIsVisible(spec: StoredKind): SQL {
    return sql`(visible.id IS NOT NULL OR NOT EXISTS (SELECT 1 FROM ${sql.raw(spec.relationName)} r WHERE ${sql.raw(`r.${spec.relationKey}`)} = e.id))`;
  }
}
