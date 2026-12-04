import { Inject, Injectable } from '@nestjs/common';
import { and, eq, inArray, or, sql, type SQL } from 'drizzle-orm';
import { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { booksByIsbn, booksByTitle, openableBooks, type BookTitleHit } from '../../common/book-clues/book-clues';
import { accentInsensitiveIlike, buildSearchPattern } from '../../common/utils/accent-insensitive-search.utils';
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
const SEARCH_TERMS = 8;
const AUTHOR_SIMILARITY = 0.5;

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

@Injectable()
export class AnnotationImportRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  findByIsbn(access: HubAccess, isbns: readonly string[]): Promise<[string, number][]> {
    return booksByIsbn(this.db, access, isbns);
  }

  findByTitle(access: HubAccess, titles: readonly string[]): Promise<BookTitleHit[]> {
    return booksByTitle(this.db, access, titles);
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
      .where(and(openableBooks(this.db, access), or(everyTerm, closeTitle, byAuthor)))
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
