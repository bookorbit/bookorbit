import { PgDialect } from 'drizzle-orm/pg-core';

import { METADATA_HEALTH_FIELDS, READ_SO_FAR_GROUP_STATUSES, STATISTICS_LENS_KINDS, type StatisticsLens } from '@bookorbit/types';

import { LOW_SCORE_LENS, countLens, isBlank, readGroupSql, statisticsLensCondition, trimmedText } from './statistics-lens.registry';
import { bookMetadata } from '../../db/schema';

const dialect = new PgDialect();
const context = { userId: 7, timeZone: 'America/New_York', languageSpellings: ['en', 'English'] };

function render(lens: StatisticsLens, ctx = context) {
  return dialect.sqlToQuery(statisticsLensCondition(lens, ctx));
}

const oneOfEachKind: StatisticsLens[] = [
  { kind: 'missing', field: 'isbn' },
  { kind: 'score', low: 80, high: 89 },
  { kind: 'fetched', age: 'stale' },
  { kind: 'files', state: 'missing' },
  { kind: 'format', format: 'epub' },
  { kind: 'language', key: 'en' },
  { kind: 'decade', decade: 1990 },
  { kind: 'year', year: 2024 },
  { kind: 'pages', range: { low: 200, high: 250 } },
  { kind: 'hours', range: { low: 3, high: 6 } },
  { kind: 'publisher', name: 'Tor' },
  { kind: 'narrator', narratorId: 42 },
  { kind: 'genre', genreId: null },
  { kind: 'read', group: 'finished' },
  { kind: 'added', month: '2025-03' },
];

describe('statistics lens registry', () => {
  it('has a condition for every lens kind, written over books and book_metadata', () => {
    expect(new Set(oneOfEachKind.map((lens) => lens.kind))).toEqual(new Set(STATISTICS_LENS_KINDS));
    for (const lens of oneOfEachKind) {
      const { sql: text } = render(lens);
      expect(text.length).toBeGreaterThan(0);
      expect(text).not.toMatch(/"(libraries|users)"\./);
    }
  });

  it('has a condition for every missing detail', () => {
    for (const field of METADATA_HEALTH_FIELDS) {
      expect(() => render({ kind: 'missing', field })).not.toThrow();
    }
  });

  it('counts a blank string as missing, trimming what JavaScript trims', () => {
    const { sql: text, params } = dialect.sqlToQuery(isBlank(bookMetadata.publisher));
    expect(text).toBe(`coalesce(btrim("book_metadata"."publisher", $1), '') = ''`);
    const trimmed = new Set([...(params[0] as string)]);
    for (let code = 0; code <= 0xffff; code++) {
      const char = String.fromCharCode(code);
      if (code >= 0xd800 && code <= 0xdfff) continue;
      expect(trimmed.has(char), `U+${code.toString(16)}`).toBe(char.trim() === '');
    }
    expect(dialect.sqlToQuery(trimmedText(bookMetadata.language)).sql).toBe('btrim("book_metadata"."language", $1)');
  });

  it('needs both ISBNs blank for a missing ISBN', () => {
    const { sql: text } = render({ kind: 'missing', field: 'isbn' });
    expect(text).toContain('"book_metadata"."isbn13"');
    expect(text).toContain(' and ');
    expect(text).toContain('"book_metadata"."isbn10"');
  });

  it('holds scores to 0..100 and bounds a grade inclusively', () => {
    const { sql: text, params } = render({ kind: 'score', low: 80, high: 89 });
    expect(text).toBe('least(greatest("book_metadata"."metadata_score", 0), 100) between $1 and $2');
    expect(params).toEqual([80, 89]);
    expect(render(LOW_SCORE_LENS).params).toEqual([0, 49]);
  });

  it('dates freshness by six calendar months', () => {
    expect(render({ kind: 'fetched', age: 'never' }).sql).toBe('"book_metadata"."last_metadata_fetch_at" is null');
    expect(render({ kind: 'fetched', age: 'recent' })).toMatchObject({
      sql: '"book_metadata"."last_metadata_fetch_at" >= now() - make_interval(months => $1)',
      params: [6],
    });
    expect(render({ kind: 'fetched', age: 'stale' }).sql).toContain('< now() - make_interval(months => $1)');
  });

  it('lists a format through a content file of that lower-case format', () => {
    const { sql: text, params } = render({ kind: 'format', format: 'm4b' });
    expect(text).toContain('from "book_files" "lens_file"');
    expect(text).toContain(`"lens_file"."role" = 'content'`);
    expect(text).toContain('lower("lens_file"."format") = $1');
    expect(params).toEqual(['m4b']);
  });

  it('matches a language key by the spellings that fold to it', () => {
    const { sql: text, params } = render({ kind: 'language', key: 'en' });
    expect(text).toBe('btrim("book_metadata"."language", $1) in ($2, $3)');
    expect(params.slice(1)).toEqual(['en', 'English']);
    expect(render({ kind: 'language', key: 'fr' }, { ...context, languageSpellings: [] }).sql).toBe('false');
    expect(() => render({ kind: 'language', key: 'fr' }, { userId: 1, timeZone: 'UTC' })).toThrow(/spellings/);
  });

  it('lists no language as a blank value or a spelling that folds to none', () => {
    const blank = dialect.sqlToQuery(isBlank(bookMetadata.language)).sql;
    expect(render({ kind: 'language', key: null }, { ...context, languageSpellings: [] }).sql).toBe(blank);
    const { sql: text, params } = render({ kind: 'language', key: null }, { ...context, languageSpellings: ['und', 'UND'] });
    expect(text).toBe(`(${blank} or btrim("book_metadata"."language", $2) in ($3, $4))`);
    expect(params.slice(2)).toEqual(['und', 'UND']);
    expect(() => render({ kind: 'language', key: null }, { userId: 1, timeZone: 'UTC' })).toThrow(/spellings/);
  });

  it('lists a decade as its ten years', () => {
    expect(render({ kind: 'decade', decade: 1990 })).toMatchObject({
      sql: '("book_metadata"."published_year" >= $1 and "book_metadata"."published_year" < $2)',
      params: [1990, 2000],
    });
    expect(render({ kind: 'year', year: null }).sql).toBe('"book_metadata"."published_year" is null');
  });

  it('measures pages and hours only over zero, with an exclusive or open upper edge', () => {
    const closed = render({ kind: 'pages', range: { low: 0, high: 50 } });
    expect(closed.sql).toBe(
      '(coalesce("book_metadata"."page_count", 0) > 0 and ("book_metadata"."page_count" >= $1 and "book_metadata"."page_count" < $2))',
    );
    expect(closed.params).toEqual([0, 50]);
    expect(render({ kind: 'pages', range: { low: 1000, high: null } }).sql).toBe(
      '(coalesce("book_metadata"."page_count", 0) > 0 and "book_metadata"."page_count" >= $1)',
    );
    expect(render({ kind: 'pages', range: null }).sql).toBe('not (coalesce("book_metadata"."page_count", 0) > 0)');
    expect(render({ kind: 'missing', field: 'pages' }).sql).toBe(render({ kind: 'pages', range: null }).sql);
    expect(render({ kind: 'hours', range: { low: 3, high: 6 } }).params).toEqual([10_800, 21_600]);
  });

  it('matches a publisher by its trimmed name, case kept', () => {
    const { sql: text, params } = render({ kind: 'publisher', name: 'Tor' });
    expect(text).toBe('btrim("book_metadata"."publisher", $1) = $2');
    expect(params[1]).toBe('Tor');
    expect(render({ kind: 'publisher', name: null }).sql).toBe(dialect.sqlToQuery(isBlank(bookMetadata.publisher)).sql);
  });

  it('counts an audiobook with no narrator, and any book carrying a narrator', () => {
    const none = render({ kind: 'narrator', narratorId: null }).sql;
    expect(none).toContain('coalesce("book_metadata"."duration_seconds", 0) > 0');
    expect(none).toContain('not exists (select 1 from "book_narrators" "lens_narrator"');
    const one = render({ kind: 'narrator', narratorId: 42 });
    expect(one.sql).toContain('"lens_narrator"."narrator_id" = $1');
    expect(one.sql).not.toContain('duration_seconds');
    expect(one.params).toEqual([42]);
  });

  it('groups the reader’s statuses as the contract does, with no status row as not started', () => {
    const { sql: text, params } = dialect.sqlToQuery(readGroupSql(7));
    expect(text).toContain('"lens_status"."user_id" = $1');
    expect(params).toEqual([
      7,
      ...(['finished', 'reading', 'paused'] as const).flatMap((group) => READ_SO_FAR_GROUP_STATUSES[group].flatMap((status) => [status, group])),
      'not-started',
    ]);
    expect(render({ kind: 'read', group: 'not-started' }).params.at(-1)).toBe('not-started');
  });

  it('places an added month or year in the reader’s zone', () => {
    expect(render({ kind: 'added', month: '2025-03' })).toMatchObject({
      sql: `to_char("books"."added_at" at time zone $1, 'YYYY-MM') = $2`,
      params: ['America/New_York', '2025-03'],
    });
    expect(render({ kind: 'added', year: 2025 })).toMatchObject({
      sql: `to_char("books"."added_at" at time zone $1, 'YYYY') = $2`,
      params: ['America/New_York', '2025'],
    });
  });

  it('counts a lens with its own condition', () => {
    const { sql: text } = dialect.sqlToQuery(countLens({ kind: 'files', state: 'missing' }, context));
    expect(text).toBe(`count(*) filter (where "books"."status" = 'missing')::int`);
  });
});
