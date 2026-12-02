import { Inject, Injectable } from '@nestjs/common';
import { and, eq, inArray, ne, or, sql, type SQL } from 'drizzle-orm';
import { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { accentInsensitiveIlike, buildSearchPattern } from '../../common/utils/accent-insensitive-search.utils';
import { buildContentFilterClauses } from '../../common/utils/content-filter-sql.utils';
import { canonicalIsbn13, isbn10FromIsbn13 } from '../../common/text-match/isbn-normalize';
import { DB } from '../../db';
import * as schema from '../../db/schema';
import {
  annotationPositions,
  annotations,
  authors,
  bookAuthors,
  bookFiles,
  bookMetadata,
  books,
  type NewAnnotation,
  type NewAnnotationPosition,
} from '../../db/schema';
import type { HubAccess } from './annotation.repository';

type Db = NodePgDatabase<typeof schema>;
type DbTx = Parameters<Parameters<Db['transaction']>[0]>[0];

const IMPORT_LOCK = 'annotation_import';
const ID_BATCH = 1_000;
const INSERT_BATCH = 500;
/** Books sharing one title that are still compared by author. "Poems" can be on a shelf many times. */
const HITS_PER_TITLE = 200;
const SEARCH_TERMS = 8;
const AUTHOR_SIMILARITY = 0.5;

export interface ImportTitleHit {
  /** Which of the titles asked about, by its place in the list. */
  at: number;
  bookId: number;
  /** 2: the whole title is the same. 1: one title is the other without its subtitle or bracketed part. */
  tier: number;
}

export interface ImportCandidateRow {
  bookId: number;
  title: string | null;
  authors: string[];
  year: number | null;
  fileId: number | null;
  format: string | null;
}

export interface ExistingQuote {
  id: number;
  text: string;
  cfi: string | null;
  deleted: boolean;
}

export interface ImportedAnnotation {
  annotation: NewAnnotation;
  position: Omit<NewAnnotationPosition, 'annotationId'>;
}

/** Comparable form of a title: no case, accents, punctuation or doubled spaces. Both sides go through it, so they cannot drift. */
function titleKey(value: SQL): SQL {
  return sql`btrim(regexp_replace(lower(public.bookorbit_unaccent(${value})), '[[:space:][:punct:]]+', ' ', 'g'))`;
}

/** The same without bracketed parts and anything after a colon or semicolon: "Walden; or, Life in the Woods" is "walden". */
function shortTitleKey(value: SQL): SQL {
  return titleKey(sql`regexp_replace(regexp_replace(${value}, '[([][^])]*[])]', ' ', 'g'), '[:;].*$', '')`);
}

@Injectable()
export class AnnotationImportRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  /** The books an import may touch: those the account can open. */
  private openable(access: HubAccess): SQL {
    if (access.libraryIds.length === 0) return sql`false`;
    return and(
      inArray(books.libraryId, access.libraryIds),
      ne(books.status, 'processing'),
      ...(access.contentFilters ? buildContentFilterClauses(access.contentFilters, this.db) : []),
    )!;
  }

  /** Books holding any of these ISBN-13s, or the ISBN-10 of one, as `[isbn13, bookId]`. */
  async findByIsbn(access: HubAccess, isbns: readonly string[]): Promise<[string, number][]> {
    const hits: [string, number][] = [];
    for (let start = 0; start < isbns.length; start += ID_BATCH) {
      const isbn13s = isbns.slice(start, start + ID_BATCH);
      const isbn10s = isbn13s.map((isbn) => isbn10FromIsbn13(isbn)).filter((isbn) => isbn !== undefined);
      const rows = await this.db
        .select({ bookId: books.id, isbn13: bookMetadata.isbn13, isbn10: bookMetadata.isbn10 })
        .from(bookMetadata)
        .innerJoin(books, eq(books.id, bookMetadata.bookId))
        .where(
          and(
            this.openable(access),
            or(inArray(bookMetadata.isbn13, isbn13s), isbn10s.length > 0 ? inArray(bookMetadata.isbn10, isbn10s) : undefined),
          ),
        );
      const asked = new Set(isbn13s);
      for (const row of rows) {
        const own = new Set([canonicalIsbn13(row.isbn13), canonicalIsbn13(row.isbn10)]);
        for (const isbn of own) if (isbn && asked.has(isbn)) hits.push([isbn, row.bookId]);
      }
    }
    return hits;
  }

  /** Books whose title is one of these, or one of these with or without a subtitle. Reads the shelf once for the whole list. */
  async findByTitle(access: HubAccess, titles: readonly string[]): Promise<ImportTitleHit[]> {
    if (titles.length === 0) return [];
    const result = await this.db.execute<{ at: number; book_id: number; tier: number }>(sql`
      with wanted as materialized (
        select (t.position - 1)::int as at, ${titleKey(sql`t.title`)} as full_key, ${shortTitleKey(sql`t.title`)} as short_key
        from jsonb_array_elements_text(${JSON.stringify(titles)}::jsonb) with ordinality as t(title, position)
      ),
      shelf as materialized (
        select ${books.id} as book_id, ${titleKey(sql`${bookMetadata.title}`)} as full_key, ${shortTitleKey(sql`${bookMetadata.title}`)} as short_key,
          ${titleKey(sql`concat_ws(' ', ${bookMetadata.title}, ${bookMetadata.subtitle})`)} as long_key
        from ${books} inner join ${bookMetadata} on ${bookMetadata.bookId} = ${books.id}
        where ${bookMetadata.title} is not null and ${this.openable(access)}
      ),
      hits as (
        select w.at, s.book_id, 2 as tier from wanted w inner join shelf s on s.full_key = w.full_key where w.full_key <> ''
        union all
        select w.at, s.book_id, 2 from wanted w inner join shelf s on s.long_key = w.full_key where w.full_key <> ''
        union all
        select w.at, s.book_id, 1 from wanted w inner join shelf s on s.short_key = w.full_key where w.full_key <> ''
        union all
        select w.at, s.book_id, 1 from wanted w inner join shelf s on s.full_key = w.short_key where w.short_key <> ''
      ),
      best as (
        select at, book_id, max(tier) as tier from hits group by at, book_id
      )
      select at, book_id, tier
      from (select *, row_number() over (partition by at order by tier desc, book_id) as place from best) as ranked
      where place <= ${HITS_PER_TITLE}
    `);
    return result.rows.map((row) => ({ at: Number(row.at), bookId: Number(row.book_id), tier: Number(row.tier) }));
  }

  /** The books closest to what was typed, or to a title and author the file names. Best first. */
  async search(access: HubAccess, query: string, author: string | undefined, limit: number): Promise<number[]> {
    const authorBooks = (condition: SQL) =>
      sql`${books.id} in (select ${bookAuthors.bookId} from ${bookAuthors} inner join ${authors} on ${authors.id} = ${bookAuthors.authorId} where ${condition})`;
    const terms = query
      .split(/\s+/)
      .filter((term) => /[\p{L}\p{N}]/u.test(term))
      .slice(0, SEARCH_TERMS);
    const everyTerm = and(
      ...terms.map((term) => {
        const pattern = buildSearchPattern(term);
        return or(
          accentInsensitiveIlike(bookMetadata.title, pattern),
          accentInsensitiveIlike(bookMetadata.subtitle, pattern),
          authorBooks(accentInsensitiveIlike(authors.name, pattern)),
        );
      }),
    );
    const closeness = sql<number>`similarity(public.bookorbit_unaccent(${bookMetadata.title}), public.bookorbit_unaccent(${query}))`;
    const closeTitle = sql`public.bookorbit_unaccent(${bookMetadata.title}) % public.bookorbit_unaccent(${query})`;
    const byAuthor = author
      ? authorBooks(
          sql`similarity(public.bookorbit_unaccent(${authors.name}), public.bookorbit_unaccent(${author})) >= ${AUTHOR_SIMILARITY}
            or word_similarity(public.bookorbit_unaccent(${authors.name}), public.bookorbit_unaccent(${author})) >= 0.8`,
        )
      : sql`false`;
    const rows = await this.db
      .select({ bookId: books.id })
      .from(books)
      .innerJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .where(and(this.openable(access), or(everyTerm, closeTitle, byAuthor)))
      .orderBy(
        sql`${closeness} + case when ${everyTerm ?? sql`false`} then 0.5 else 0 end + case when ${byAuthor} then 0.4 else 0 end desc`,
        bookMetadata.title,
        books.id,
      )
      .limit(limit);
    return rows.map((row) => row.bookId);
  }

  /** What a candidate shows, with the file its highlights are placed in: an EPUB or KEPUB when there is one, else the main file. */
  async findCandidates(bookIds: readonly number[]): Promise<Map<number, ImportCandidateRow>> {
    const found = new Map<number, ImportCandidateRow>();
    for (let start = 0; start < bookIds.length; start += ID_BATCH) {
      const file = this.db
        .select({ id: bookFiles.id, format: bookFiles.format })
        .from(bookFiles)
        .where(and(eq(bookFiles.bookId, books.id), eq(bookFiles.role, 'content'), sql`${bookFiles.format} is not null`))
        .orderBy(
          sql`${bookFiles.format} in ('epub', 'kepub') desc`,
          sql`${bookFiles.id} is not distinct from ${books.primaryFileId} desc`,
          sql`${bookFiles.sortOrder} nulls last`,
          bookFiles.id,
        )
        .limit(1)
        .as('import_file');
      const rows = await this.db
        .select({
          bookId: books.id,
          title: bookMetadata.title,
          year: sql<number | null>`coalesce(${bookMetadata.publishedYear}, ${bookMetadata.originalPublishedYear})`,
          authors: sql<
            string[]
          >`coalesce((select json_agg(${authors.name} order by ${bookAuthors.displayOrder}, ${authors.id}) from ${bookAuthors} inner join ${authors} on ${authors.id} = ${bookAuthors.authorId} where ${bookAuthors.bookId} = ${books.id}), '[]'::json)`,
          fileId: file.id,
          format: file.format,
        })
        .from(books)
        .leftJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
        .leftJoinLateral(file, sql`true`)
        .where(inArray(books.id, bookIds.slice(start, start + ID_BATCH)));
      for (const row of rows) found.set(row.bookId, row);
    }
    return found;
  }

  /** Every highlight the reader has in the book, the trash included. */
  async findExisting(userId: number, bookId: number, tx: Db | DbTx = this.db): Promise<ExistingQuote[]> {
    return tx
      .select({
        id: annotations.id,
        text: annotations.text,
        cfi: annotationPositions.pos0,
        deleted: sql<boolean>`${annotations.deletedAt} is not null`,
      })
      .from(annotations)
      .leftJoin(annotationPositions, and(eq(annotationPositions.annotationId, annotations.id), eq(annotationPositions.format, 'cfi')))
      .where(and(eq(annotations.userId, userId), eq(annotations.bookId, bookId)))
      .orderBy(annotations.id);
  }

  /**
   * Runs one book's import alone: `work` sees the book's highlights as they are once any other import
   * for the same reader has ended, so two sent at once cannot both add the same highlight.
   */
  async exclusively<T>(userId: number, bookId: number, work: (existing: ExistingQuote[], tx: DbTx) => Promise<T>): Promise<T> {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${IMPORT_LOCK}), ${userId}::int)`);
      return work(await this.findExisting(userId, bookId, tx), tx);
    });
  }

  async insert(rows: readonly ImportedAnnotation[], tx: DbTx): Promise<void> {
    for (let start = 0; start < rows.length; start += INSERT_BATCH) {
      const batch = rows.slice(start, start + INSERT_BATCH);
      const inserted = await tx
        .insert(annotations)
        .values(batch.map((row) => row.annotation))
        .returning({ id: annotations.id });
      await tx.insert(annotationPositions).values(batch.map((row, index) => ({ ...row.position, annotationId: inserted[index].id })));
    }
  }
}
