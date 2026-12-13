import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

import {
  type IssueColumns,
  issueDateColumns,
  magazineIssue,
  magazineIssueColumns,
  magazineIssueSql,
  toBookIssue,
  touchesPublishedDate,
  withIssueDetails,
} from './published-date-precision.utils';

type DatePatch = Parameters<typeof withIssueDetails>[0];

const render = (value: unknown) => new PgDialect().sqlToQuery(value as SQL);

const columns = (values: Partial<IssueColumns>): IssueColumns => ({
  publishedDate: null,
  publishedYear: null,
  publishedDatePrecision: null,
  issueEndDate: null,
  issueNumberEnd: null,
  issueLabel: null,
  issueSpecial: null,
  seriesIndex: null,
  seriesVolumeIndex: null,
  ...values,
});

describe('issueDateColumns', () => {
  it.each([
    ['a day', { date: '1928-07-15', precision: 'day', endDate: null }, ['1928-07-15', 1928, 'day', null]],
    ['a week', { date: '2024-05-08', precision: 'day', endDate: '2024-05-14' }, ['2024-05-08', 2024, 'day', '2024-05-14']],
    ['a month', { date: '1928-07-01', precision: 'month', endDate: null }, ['1928-07-01', 1928, 'month', null]],
    ['two months across New Year', { date: '1923-12-01', precision: 'month', endDate: '1924-01-01' }, ['1923-12-01', 1923, 'month', '1924-01-01']],
    ['a year, which stores no day to show', { date: '1928-01-01', precision: 'year', endDate: null }, [null, 1928, 'year', null]],
  ] as const)('stores %s', (_case, date, [publishedDate, publishedYear, publishedDatePrecision, issueEndDate]) => {
    expect(issueDateColumns(date)).toEqual({ publishedDate, publishedYear, publishedDatePrecision, issueEndDate });
  });

  it('clears every date column for an issue without a date', () => {
    expect(issueDateColumns(null)).toEqual({ publishedDate: null, publishedYear: null, publishedDatePrecision: null, issueEndDate: null });
  });
});

describe('toBookIssue', () => {
  it.each([
    ['a day', { date: '1928-07-15', precision: 'day', endDate: null }],
    ['a week', { date: '2024-05-08', precision: 'day', endDate: '2024-05-14' }],
    ['a month', { date: '1928-07-01', precision: 'month', endDate: null }],
    ['a double month', { date: '1923-07-01', precision: 'month', endDate: '1923-08-01' }],
    ['a year', { date: '1928-01-01', precision: 'year', endDate: null }],
  ] as const)('reads back what was stored for %s', (_case, date) => {
    const { date: start, precision, endDate } = toBookIssue(columns(issueDateColumns(date) as Partial<IssueColumns>));

    expect({ date: start, precision, endDate }).toEqual(date);
  });

  it('takes a date without a precision as a full date, as every date stored before magazines is', () => {
    expect(toBookIssue(columns({ publishedDate: '1928-07-01', publishedYear: 1928 }))).toMatchObject({ date: '1928-07-01', precision: 'day' });
  });

  it('gives a year alone its first of January, four digits wide', () => {
    expect(toBookIssue(columns({ publishedYear: 1928 }))).toMatchObject({ date: '1928-01-01', precision: 'year', endDate: null });
    expect(toBookIssue(columns({ publishedYear: 985 })).date).toBe('0985-01-01');
  });

  it('has no date, precision or end without a date or year', () => {
    expect(toBookIssue(columns({ issueEndDate: '1928-08-01', publishedDatePrecision: 'month' }))).toMatchObject({
      date: null,
      precision: null,
      endDate: null,
    });
  });

  it('names the number, volume, label and special, and drops a second number that has no first', () => {
    const named = columns({ seriesIndex: '7', issueNumberEnd: '8', seriesVolumeIndex: '2', issueLabel: 'Fall Quarterly', issueSpecial: true });

    expect(toBookIssue(named)).toMatchObject({ number: '7', numberEnd: '8', volume: '2', label: 'Fall Quarterly', special: true });
    expect(toBookIssue({ ...named, seriesIndex: null })).toMatchObject({ number: null, numberEnd: null, volume: '2' });
    expect(toBookIssue({ ...named, seriesIndex: '12' })).toMatchObject({ number: '12', numberEnd: null });
    expect(toBookIssue({ ...named, seriesIndex: '9', issueNumberEnd: '10' })).toMatchObject({ number: '9', numberEnd: '10' });
    expect(toBookIssue(columns({})).special).toBe(false);
  });
});

describe('withIssueDetails', () => {
  it('leaves a patch without a date, or one that states the precision, as it is', () => {
    const title = { title: 'Wired' };
    const issue = { ...issueDateColumns({ date: '1928-07-01', precision: 'month', endDate: null }) };
    const cleared = issueDateColumns(null);

    expect(withIssueDetails(title as never)).toBe(title);
    expect(withIssueDetails(issue)).toBe(issue);
    expect(withIssueDetails(cleared)).toBe(cleared);
  });

  it('keeps the stored precision and end only while the date and year are the ones already stored', () => {
    const patch = withIssueDetails<DatePatch>({ publishedDate: '1928-07-01', publishedYear: 1928 });

    expect(patch).toMatchObject({ publishedDate: '1928-07-01', publishedYear: 1928 });
    const unchanged = '"published_date" IS NOT DISTINCT FROM $1::date AND "book_metadata"."published_year" IS NOT DISTINCT FROM $2::integer';
    expect(render(patch.publishedDatePrecision)).toMatchObject({
      sql: `CASE WHEN "book_metadata".${unchanged} THEN "book_metadata"."published_date_precision" END`,
      params: ['1928-07-01', 1928],
    });
    expect(render(patch.issueEndDate)).toMatchObject({
      sql: `CASE WHEN "book_metadata".${unchanged} THEN "book_metadata"."issue_end_date" END`,
      params: ['1928-07-01', 1928],
    });
  });

  it.each([
    ['the date alone', { publishedDate: '1928-07-01' }, '"book_metadata"."published_date" IS NOT DISTINCT FROM $1::date AND true', ['1928-07-01']],
    ['the year alone', { publishedYear: 1928 }, 'true AND "book_metadata"."published_year" IS NOT DISTINCT FROM $1::integer', [1928]],
    [
      'a clearing',
      { publishedDate: null, publishedYear: null },
      '"book_metadata"."published_date" IS NOT DISTINCT FROM $1::date AND "book_metadata"."published_year" IS NOT DISTINCT FROM $2::integer',
      [null, null],
    ],
  ])('compares only what the patch writes: %s', (_case, patch, condition, params) => {
    expect(render(withIssueDetails<DatePatch>(patch).publishedDatePrecision)).toMatchObject({
      sql: `CASE WHEN ${condition} THEN "book_metadata"."published_date_precision" END`,
      params,
    });
  });

  it('keeps the end of a double number only beside the number it belongs to', () => {
    const patch = withIssueDetails<DatePatch>({ seriesIndex: '7' });

    expect(render(patch.issueNumberEnd)).toMatchObject({
      sql: 'CASE WHEN "book_metadata"."series_index" IS NOT DISTINCT FROM $1 THEN "book_metadata"."issue_number_end" END',
      params: ['7'],
    });
    const stated = { seriesIndex: '7', issueNumberEnd: '8' };
    expect(withIssueDetails(stated)).toBe(stated);
  });

  it('knows a patch that clears the date as one that writes it', () => {
    expect(touchesPublishedDate({ publishedDate: null })).toBe(true);
    expect(touchesPublishedDate({ publishedYear: null })).toBe(true);
    expect(touchesPublishedDate({ originalPublishedYear: 1928, issueEndDate: null })).toBe(false);
  });
});

describe('magazineIssueSql', () => {
  it('names every column magazineIssue reads, with the dates as text', () => {
    const { sql: text } = new PgDialect().sqlToQuery(magazineIssueSql('m', 'series'));

    expect([...text.matchAll(/as "(\w+)"/g)].map((match) => match[1]).sort()).toEqual(Object.keys(magazineIssueColumns).sort());
    expect(text).toContain('"m".published_date::text');
    expect(text).toContain('"m".issue_end_date::text');
    expect(text).toContain('"series".kind');
  });
});

describe('magazineIssue', () => {
  const july = columns({
    publishedDate: '1928-07-01',
    publishedYear: 1928,
    publishedDatePrecision: 'month',
    seriesIndex: '4',
    seriesVolumeIndex: '3',
  });

  it('names an issue and its magazine', () => {
    expect(magazineIssue({ ...july, seriesKind: 'periodical', seriesName: 'Amazing Stories' })).toEqual({
      seriesName: 'Amazing Stories',
      issue: { date: '1928-07-01', precision: 'month', endDate: null, number: '4', numberEnd: null, volume: '3', label: null, special: false },
    });
  });

  it('adds nothing to a book of a book series, or of none', () => {
    expect(magazineIssue({ ...july, seriesKind: 'books', seriesName: 'Dune' })).toEqual({});
    expect(magazineIssue({ ...july, seriesKind: null, seriesName: null })).toEqual({});
  });
});
