import { sql, type SQL } from 'drizzle-orm';
import type { BookIssue, BookRecommendation, IssueDate, PublishedDatePrecision, SeriesKind } from '@bookorbit/types';

import { bookMetadata, bookSeries } from '../../db/schema';

type DateColumns = Pick<Partial<typeof bookMetadata.$inferInsert>, 'publishedDate' | 'publishedYear' | 'publishedDatePrecision' | 'issueEndDate'>;
type IssueColumnsPatch = DateColumns & Pick<Partial<typeof bookMetadata.$inferInsert>, 'seriesIndex' | 'issueNumberEnd'>;

/** Whether a patch writes the published date, which a magazine issue is ordered by. */
export function touchesPublishedDate(patch: object): boolean {
  return Object.prototype.hasOwnProperty.call(patch, 'publishedDate') || Object.prototype.hasOwnProperty.call(patch, 'publishedYear');
}

/**
 * For an UPDATE that writes a date without saying how exact it is, which is every editor and
 * provider: the stored precision and range stay while the date is the same, and go when it changes.
 * Released clients send the date back with every edit, so an unrelated edit must not turn
 * "March 2024" into March 1. The end of a number ("7-8") follows its start the same way.
 */
export function withIssueDetails<T extends IssueColumnsPatch>(patch: T): T {
  if (patch.seriesIndex === undefined || patch.issueNumberEnd !== undefined) return withDatePrecision(patch);
  return { ...withDatePrecision(patch), issueNumberEnd: issueNumberEndBeside(patch.seriesIndex) };
}

/** The end of the stored number while the update it goes into keeps the number itself. */
export function issueNumberEndBeside(seriesIndex: string | null) {
  return sql<string | null>`CASE WHEN ${bookMetadata.seriesIndex} IS NOT DISTINCT FROM ${seriesIndex} THEN ${bookMetadata.issueNumberEnd} END`;
}

function withDatePrecision<T extends DateColumns>(patch: T): T {
  if (!touchesPublishedDate(patch) || patch.publishedDatePrecision !== undefined) return patch;
  const sameDate =
    patch.publishedDate === undefined ? sql`true` : sql`${bookMetadata.publishedDate} IS NOT DISTINCT FROM ${patch.publishedDate}::date`;
  const sameYear =
    patch.publishedYear === undefined ? sql`true` : sql`${bookMetadata.publishedYear} IS NOT DISTINCT FROM ${patch.publishedYear}::integer`;
  const unchanged = sql`${sameDate} AND ${sameYear}`;
  return {
    ...patch,
    publishedDatePrecision: sql`CASE WHEN ${unchanged} THEN ${bookMetadata.publishedDatePrecision} END`,
    issueEndDate: sql`CASE WHEN ${unchanged} THEN ${bookMetadata.issueEndDate} END`,
  };
}

/** The date columns an issue date is stored in. Null clears them. */
export function issueDateColumns(date: IssueDate | null): Required<DateColumns> {
  if (!date) return { publishedDate: null, publishedYear: null, publishedDatePrecision: null, issueEndDate: null };
  const { precision } = date;
  // A month is stored as its first day, so equal months compare equal however they were sent.
  const stored = (day: string) => (precision === 'month' ? `${day.slice(0, 7)}-01` : day);
  const publishedDate = precision === 'year' ? null : stored(date.date);
  const endDate = publishedDate && date.endDate ? stored(date.endDate) : null;
  return {
    publishedDate,
    publishedYear: Number(date.date.slice(0, 4)),
    publishedDatePrecision: precision,
    issueEndDate: publishedDate && endDate && endDate > publishedDate ? endDate : null,
  };
}

export type IssueColumns = {
  publishedDate: string | null;
  publishedYear: number | null;
  publishedDatePrecision: PublishedDatePrecision | null;
  issueEndDate: string | null;
  issueNumberEnd: string | null;
  issueLabel: string | null;
  issueSpecial: boolean | null;
  /** The number and volume in the magazine, from its membership. */
  seriesIndex: string | null;
  seriesVolumeIndex: string | null;
};

export function toBookIssue(row: IssueColumns): BookIssue {
  const date = row.publishedDate ?? (row.publishedYear === null ? null : `${String(row.publishedYear).padStart(4, '0')}-01-01`);
  const precision = date === null ? null : row.publishedDate === null ? 'year' : row.publishedDatePrecision === 'month' ? 'month' : 'day';
  return {
    date,
    precision,
    endDate: row.publishedDate === null ? null : row.issueEndDate,
    number: row.seriesIndex,
    numberEnd: row.issueNumberEnd !== null && Number(row.issueNumberEnd) > Number(row.seriesIndex ?? NaN) ? row.issueNumberEnd : null,
    volume: row.seriesVolumeIndex,
    label: row.issueLabel,
    special: row.issueSpecial ?? false,
  };
}

/** What `magazineIssue` reads, for a query that left joins `bookSeries` on the book's own `seriesId`. */
export const magazineIssueColumns = {
  seriesKind: bookSeries.kind,
  seriesName: bookSeries.name,
  publishedDate: bookMetadata.publishedDate,
  publishedYear: bookMetadata.publishedYear,
  publishedDatePrecision: bookMetadata.publishedDatePrecision,
  issueEndDate: bookMetadata.issueEndDate,
  issueNumberEnd: bookMetadata.issueNumberEnd,
  issueLabel: bookMetadata.issueLabel,
  issueSpecial: bookMetadata.issueSpecial,
  seriesIndex: bookMetadata.seriesIndex,
  seriesVolumeIndex: bookMetadata.seriesVolumeIndex,
};

export type MagazineIssueRow = IssueColumns & { seriesKind: SeriesKind | null; seriesName: string | null };

/**
 * `magazineIssueColumns` for a hand-written query, by the names it gives the two tables. The dates are
 * cast because node-postgres reads a bare date as local midnight.
 */
export function magazineIssueSql(metadata: string, series: string): SQL {
  const [m, s] = [sql.identifier(metadata), sql.identifier(series)];
  return sql`
    ${s}.kind as "seriesKind",
    ${s}.name as "seriesName",
    ${m}.published_date::text as "publishedDate",
    ${m}.published_year as "publishedYear",
    ${m}.published_date_precision as "publishedDatePrecision",
    ${m}.issue_end_date::text as "issueEndDate",
    ${m}.issue_number_end as "issueNumberEnd",
    ${m}.issue_label as "issueLabel",
    ${m}.issue_special as "issueSpecial",
    ${m}.series_index as "seriesIndex",
    ${m}.series_volume_index as "seriesVolumeIndex"`;
}

/** Names a book whose series is a magazine, in a list that says nothing of other books' series. Empty for those. */
export function magazineIssue(row: MagazineIssueRow): Pick<BookRecommendation, 'issue' | 'seriesName'> {
  return row.seriesKind === 'periodical' && row.seriesName !== null ? { issue: toBookIssue(row), seriesName: row.seriesName } : {};
}
