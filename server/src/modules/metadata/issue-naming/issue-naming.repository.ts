import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, gt, inArray, or, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { PublishedDatePrecision, RegexMetadataConfig } from '@bookorbit/types';

import { DB } from '../../../db';
import * as schema from '../../../db/schema';
import { bookFiles, bookMetadata, books, bookSeries, bookSeriesMemberships, libraries, type MagazineNaming } from '../../../db/schema';
import { syncIssueOrderDates } from '../../../db/series-order-date-sql';

type Db = NodePgDatabase<typeof schema>;

export type Magazine = { id: number; name: string; naming: MagazineNaming };

/** An issue as it is stored, with the path its name is read from. A book without a file has no path. */
export type StoredIssueName = {
  bookId: number;
  libraryId: number;
  relPath: string | null;
  publishedDate: string | null;
  publishedYear: number | null;
  publishedDatePrecision: PublishedDatePrecision | null;
  issueEndDate: string | null;
  number: string | null;
  numberEnd: string | null;
  lockedFields: string[];
};

export type IssueDateWrite = {
  publishedDate: string | null;
  publishedYear: number | null;
  publishedDatePrecision: PublishedDatePrecision | null;
  issueEndDate: string | null;
};

export type IssueNumberWrite = { number: string | null; numberEnd: string | null };

/** What to store for one issue. A part left out stays as it is. */
export type IssueWrite = {
  bookId: number;
  date?: IssueDateWrite;
  number?: IssueNumberWrite;
  label?: string | null;
  special?: boolean;
};

const WRITE_BATCH = 500;

@Injectable()
export class IssueNamingRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  /** The magazine a folder name means: the one with that name, else the one that was renamed from it. A row a rename left without issues only comes last. */
  async findMagazine(normalizedName: string): Promise<Magazine | null> {
    const [row] = await this.db
      .select({ id: bookSeries.id, name: bookSeries.name, naming: bookSeries.issueNaming })
      .from(bookSeries)
      .where(
        and(
          eq(bookSeries.kind, 'periodical'),
          or(eq(bookSeries.normalizedName, normalizedName), sql`${bookSeries.issueNaming} -> 'folderNames' ? ${normalizedName}`),
        ),
      )
      .orderBy(
        sql`EXISTS (SELECT 1 FROM ${bookSeriesMemberships} WHERE ${bookSeriesMemberships.seriesId} = ${bookSeries.id}) DESC`,
        sql`(${bookSeries.normalizedName} = ${normalizedName}) DESC`,
        asc(bookSeries.id),
      )
      .limit(1);
    return row ? { ...row, naming: row.naming ?? {} } : null;
  }

  async findMagazineById(seriesId: number): Promise<Magazine | null> {
    const [row] = await this.db
      .select({ id: bookSeries.id, name: bookSeries.name, naming: bookSeries.issueNaming })
      .from(bookSeries)
      .where(and(eq(bookSeries.id, seriesId), eq(bookSeries.kind, 'periodical')))
      .limit(1);
    return row ? { ...row, naming: row.naming ?? {} } : null;
  }

  async findMagazineIdOfBook(bookId: number): Promise<number | null> {
    const [row] = await this.db
      .select({ id: bookSeries.id })
      .from(bookMetadata)
      .innerJoin(bookSeries, and(eq(bookSeries.id, bookMetadata.seriesId), eq(bookSeries.kind, 'periodical')))
      .where(eq(bookMetadata.bookId, bookId))
      .limit(1);
    return row?.id ?? null;
  }

  async findPendingMagazineIds(): Promise<number[]> {
    const rows = await this.db
      .select({ id: bookSeries.id })
      .from(bookSeries)
      .where(and(eq(bookSeries.kind, 'periodical'), sql`${bookSeries.issueNaming} @> '{"pending": true}'`));
    return rows.map((row) => row.id);
  }

  /** Merges top-level keys, so a pass and a rename that meet do not undo each other. */
  async updateNaming(seriesId: number, patch: MagazineNaming): Promise<void> {
    await this.db
      .update(bookSeries)
      .set({ issueNaming: sql`coalesce(${bookSeries.issueNaming}, '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb` })
      .where(eq(bookSeries.id, seriesId));
  }

  async findRules(libraryIds: readonly number[]): Promise<Map<number, RegexMetadataConfig | null>> {
    if (libraryIds.length === 0) return new Map();
    const rows = await this.db
      .select({ id: libraries.id, rules: libraries.regexMetadata })
      .from(libraries)
      .where(inArray(libraries.id, [...libraryIds]));
    return new Map(rows.map((row) => [row.id, row.rules ?? null]));
  }

  async findIssueNames(seriesId: number, afterBookId: number, limit: number): Promise<StoredIssueName[]> {
    const rows = await this.selectIssueNames()
      .where(
        and(eq(bookSeriesMemberships.seriesId, seriesId), eq(bookSeriesMemberships.displayOrder, 0), gt(bookSeriesMemberships.bookId, afterBookId)),
      )
      .orderBy(asc(bookSeriesMemberships.bookId))
      .limit(limit);
    return rows.map((row) => ({ ...row, lockedFields: row.lockedFields ?? [] }));
  }

  async findIssueNamesByBookIds(seriesId: number, bookIds: readonly number[]): Promise<StoredIssueName[]> {
    if (bookIds.length === 0) return [];
    const rows = await this.selectIssueNames().where(
      and(eq(bookSeriesMemberships.seriesId, seriesId), inArray(bookSeriesMemberships.bookId, [...bookIds])),
    );
    return rows.map((row) => ({ ...row, lockedFields: row.lockedFields ?? [] }));
  }

  private selectIssueNames() {
    return this.db
      .select({
        bookId: bookSeriesMemberships.bookId,
        libraryId: books.libraryId,
        relPath: bookFiles.relPath,
        publishedDate: bookMetadata.publishedDate,
        publishedYear: bookMetadata.publishedYear,
        publishedDatePrecision: bookMetadata.publishedDatePrecision,
        issueEndDate: bookMetadata.issueEndDate,
        number: bookSeriesMemberships.seriesIndex,
        numberEnd: bookMetadata.issueNumberEnd,
        lockedFields: bookMetadata.lockedFields,
      })
      .from(bookSeriesMemberships)
      .innerJoin(books, eq(books.id, bookSeriesMemberships.bookId))
      .innerJoin(bookMetadata, eq(bookMetadata.bookId, bookSeriesMemberships.bookId))
      .leftJoin(bookFiles, eq(bookFiles.id, books.primaryFileId));
  }

  /** Writes dates, numbers and names of issues of one magazine, one transaction for each batch. Returns the books written. */
  async writeIssues(seriesId: number, writes: readonly IssueWrite[]): Promise<number[]> {
    const written: number[] = [];
    for (let start = 0; start < writes.length; start += WRITE_BATCH) {
      const batch = writes.slice(start, start + WRITE_BATCH);
      const bookIds = batch.map((write) => write.bookId);
      await this.db.transaction(async (tx) => {
        await this.writeBatch(tx, seriesId, batch);
        await syncIssueOrderDates(tx, bookIds);
        await tx.update(books).set({ updatedAt: new Date() }).where(inArray(books.id, bookIds));
      });
      written.push(...bookIds);
    }
    return written;
  }

  private async writeBatch(tx: Pick<Db, 'execute'>, seriesId: number, batch: readonly IssueWrite[]): Promise<void> {
    const dates = batch.filter((write) => write.date !== undefined);
    if (dates.length > 0) {
      const values = dates.map(
        ({ bookId, date }) =>
          sql`(${bookId}::int, ${date!.publishedDate}::date, ${date!.publishedYear}::int, ${date!.publishedDatePrecision}::text, ${date!.issueEndDate}::date)`,
      );
      await tx.execute(sql`
        UPDATE book_metadata bm
        SET published_date = w.published_date, published_year = w.published_year, published_date_precision = w.precision, issue_end_date = w.end_date,
            updated_at = now()
        FROM (VALUES ${sql.join(values, sql`, `)}) AS w(book_id, published_date, published_year, precision, end_date)
        WHERE bm.book_id = w.book_id
      `);
    }

    const numbers = batch.filter((write) => write.number !== undefined);
    if (numbers.length > 0) {
      const values = numbers.map(({ bookId, number }) => sql`(${bookId}::int, ${number!.number}::text, ${number!.numberEnd}::text)`);
      await tx.execute(sql`
        WITH w(book_id, number, number_end) AS (VALUES ${sql.join(values, sql`, `)}), membership AS (
          UPDATE book_series_memberships m
          SET series_index = w.number, updated_at = now()
          FROM w
          WHERE m.book_id = w.book_id AND m.series_id = ${seriesId}
        )
        UPDATE book_metadata bm
        SET series_index = CASE WHEN bm.series_id = ${seriesId} THEN w.number ELSE bm.series_index END, issue_number_end = w.number_end, updated_at = now()
        FROM w
        WHERE bm.book_id = w.book_id
      `);
    }

    const names = batch.filter((write) => write.label !== undefined || write.special !== undefined);
    if (names.length > 0) {
      const values = names.map(
        ({ bookId, label, special }) => sql`(${bookId}::int, ${label !== undefined}::boolean, ${label ?? null}::text, ${special ?? null}::boolean)`,
      );
      await tx.execute(sql`
        UPDATE book_metadata bm
        SET issue_label = CASE WHEN w.sets_label THEN w.label ELSE bm.issue_label END, issue_special = coalesce(w.special, bm.issue_special), updated_at = now()
        FROM (VALUES ${sql.join(values, sql`, `)}) AS w(book_id, sets_label, label, special)
        WHERE bm.book_id = w.book_id
      `);
    }
  }
}
