import { BadRequestException } from '@nestjs/common';
import { drizzle } from 'drizzle-orm/node-postgres';
import { PgDialect } from 'drizzle-orm/pg-core';

import { CAWPILE_SLOTS, CAWPILE_SLOT_FIELDS, CAWPILE_SORT_FIELDS, type GroupRule, type Rule } from '@bookorbit/types';

import * as schema from '../../db/schema';
import { books } from '../../db/schema';
import { BookQueryBuilder } from './book-query-builder.service';
import { BookSortBuilder } from './book-sort-builder.service';

// Compiled by the real dialect over a stub client, so the assertions read the SQL production sends.
function makeDb() {
  const client = { query: () => Promise.resolve({ rows: [], fields: [] }) };
  return drizzle({ client: client as never, schema });
}

const USER_ID = 10;
const RATING_LOOKUP = /from "user_book_ratings"/g;

type RuleInput = Omit<Rule, 'type' | 'field'> & { field: string };

function group(join: 'AND' | 'OR', rules: (RuleInput | GroupRule)[]): GroupRule {
  return {
    type: 'group',
    join,
    rules: rules.map((rule) => ('join' in rule ? rule : { type: 'rule', ...rule })),
  } as GroupRule;
}

function compileWhere(filter: GroupRule, userId: number | undefined): { predicate: string; params: unknown[] } {
  const db = makeDb();
  const builder = new BookQueryBuilder(db as never, new BookSortBuilder());
  const where = builder.buildWhere(filter, { accessibleLibraryIds: [1], ...(userId === undefined ? {} : { userId }) });
  const { sql, params } = db.select({ id: books.id }).from(books).where(where).toSQL();
  const marker = 'and ';
  return { predicate: sql.slice(sql.indexOf(marker, sql.indexOf('library_id')) + marker.length, sql.length - 1), params: params.slice(1) };
}

function compileRule(rule: RuleInput) {
  return compileWhere(group('AND', [rule]), USER_ID);
}

function lookups(predicate: string): number {
  return predicate.match(RATING_LOOKUP)?.length ?? 0;
}

const ROW_SCOPE = '"user_book_ratings"."book_id" = "books"."id" and "user_book_ratings"."user_id" = $2';

describe('CAWPILE filters', () => {
  describe.each(CAWPILE_SLOTS.map((slot) => [CAWPILE_SLOT_FIELDS[slot], `cawpile_${slot}`] as const))('%s', (field, column) => {
    it.each([
      ['eq', '='],
      ['notEq', '<>'],
      ['gt', '>'],
      ['gte', '>='],
      ['lt', '<'],
      ['lte', '<='],
    ] as const)('%s compares the slot score of the requesting reader', (operator, symbol) => {
      const { predicate, params } = compileRule({ field, operator, value: 8 });

      expect(predicate).toBe(`exists ((select 1 from "user_book_ratings" where (${ROW_SCOPE} and "user_book_ratings"."${column}" ${symbol} $3)))`);
      expect(params).toEqual([USER_ID, 8]);
    });

    it('between takes both ends inclusively', () => {
      const { predicate, params } = compileRule({ field, operator: 'between', value: 3, valueTo: 7 });

      expect(predicate).toContain(`("user_book_ratings"."${column}" >= $3 and "user_book_ratings"."${column}" <= $4)`);
      expect(params).toEqual([USER_ID, 3, 7]);
    });

    it('isNotEmpty needs a scored row', () => {
      const { predicate } = compileRule({ field, operator: 'isNotEmpty' });

      expect(predicate).toBe(`exists ((select 1 from "user_book_ratings" where (${ROW_SCOPE} and "user_book_ratings"."${column}" is not null)))`);
    });

    it('isEmpty matches books with no row or no scores', () => {
      const { predicate } = compileRule({ field, operator: 'isEmpty' });

      expect(predicate).toBe(
        `not exists ((select 1 from "user_book_ratings" where (${ROW_SCOPE} and "user_book_ratings"."cawpile_score_tenths" is not null)))`,
      );
    });
  });

  describe('cawpileScore', () => {
    it.each([
      ['gte', 8.6, '>=', 86],
      ['eq', 7.3, '=', 73],
      ['notEq', 10, '<>', 100],
      ['lt', 1, '<', 10],
      ['gt', 0.1 + 6.9, '>', 70],
      ['lte', 4.6, '<=', 46],
    ] as const)('%s %s compares whole tenths on the stored score', (operator, value, symbol, tenths) => {
      const { predicate, params } = compileRule({ field: 'cawpileScore', operator, value });

      expect(predicate).toContain(`"user_book_ratings"."cawpile_score_tenths" ${symbol} $3`);
      expect(params).toEqual([USER_ID, tenths]);
    });

    it('between compares both ends in tenths', () => {
      const { predicate, params } = compileRule({ field: 'cawpileScore', operator: 'between', value: 7, valueTo: 8.9 });

      expect(predicate).toContain('("user_book_ratings"."cawpile_score_tenths" >= $3 and "user_book_ratings"."cawpile_score_tenths" <= $4)');
      expect(params).toEqual([USER_ID, 70, 89]);
    });

    it('isEmpty and isNotEmpty read the stored score', () => {
      expect(compileRule({ field: 'cawpileScore', operator: 'isEmpty' }).predicate).toMatch(
        /^not exists \(\(.*"cawpile_score_tenths" is not null\)\)\)$/,
      );
      expect(compileRule({ field: 'cawpileScore', operator: 'isNotEmpty' }).predicate).toMatch(
        /^exists \(\(.*"cawpile_score_tenths" is not null\)\)\)$/,
      );
    });
  });

  describe('cawpileKind', () => {
    it('eq and notEq compare the kind, and a book without scores matches neither', () => {
      const eq = compileRule({ field: 'cawpileKind', operator: 'eq', value: 'fiction' });
      const notEq = compileRule({ field: 'cawpileKind', operator: 'notEq', value: 'fiction' });

      expect(eq.predicate).toBe(`exists ((select 1 from "user_book_ratings" where (${ROW_SCOPE} and "user_book_ratings"."cawpile_variant" = $3)))`);
      expect(notEq.predicate).toBe(
        `exists ((select 1 from "user_book_ratings" where (${ROW_SCOPE} and "user_book_ratings"."cawpile_variant" <> $3)))`,
      );
      expect(eq.params).toEqual([USER_ID, 'fiction']);
    });
  });

  describe('several rules', () => {
    it('reads the rating row once for every comparison in an AND group', () => {
      const { predicate, params } = compileWhere(
        group('AND', [
          { field: 'cawpileC', operator: 'gte', value: 8 },
          { field: 'cawpileE', operator: 'gte', value: 8 },
          { field: 'cawpileKind', operator: 'eq', value: 'nonfiction' },
          { field: 'cawpileScore', operator: 'between', value: 7, valueTo: 8.9 },
        ]),
        USER_ID,
      );

      expect(lookups(predicate)).toBe(1);
      expect(predicate).toContain(
        '("user_book_ratings"."cawpile_c" >= $3 and "user_book_ratings"."cawpile_e" >= $4 and "user_book_ratings"."cawpile_variant" = $5 and ("user_book_ratings"."cawpile_score_tenths" >= $6 and "user_book_ratings"."cawpile_score_tenths" <= $7))',
      );
      expect(params).toEqual([USER_ID, 8, 8, 'nonfiction', 70, 89]);
    });

    it('joins the comparisons of an OR group with or inside the one lookup', () => {
      const { predicate } = compileWhere(
        group('OR', [
          { field: 'cawpileW', operator: 'gte', value: 9 },
          { field: 'cawpileP', operator: 'lte', value: 5 },
        ]),
        USER_ID,
      );

      expect(lookups(predicate)).toBe(1);
      expect(predicate).toContain('("user_book_ratings"."cawpile_w" >= $3 or "user_book_ratings"."cawpile_p" <= $4)');
    });

    it('keeps isEmpty apart from the comparisons and joins them with the join of the group', () => {
      const or = compileWhere(
        group('OR', [
          { field: 'cawpileScore', operator: 'isEmpty' },
          { field: 'cawpileScore', operator: 'gte', value: 9 },
        ]),
        USER_ID,
      ).predicate;
      const and = compileWhere(
        group('AND', [
          { field: 'cawpileC', operator: 'isEmpty' },
          { field: 'title', operator: 'isNotEmpty' },
        ]),
        USER_ID,
      ).predicate;

      expect(or).toMatch(/^\(exists \(.*\) or not exists \(.*\)\)$/);
      expect(lookups(or)).toBe(2);
      expect(and).toMatch(/^\(not exists \(.*\) and \(/);
      expect(lookups(and)).toBe(1);
    });

    it('puts the shared lookup where the first CAWPILE rule stood among the other rules', () => {
      const { predicate } = compileWhere(
        group('AND', [
          { field: 'title', operator: 'contains', value: 'Dune' },
          { field: 'cawpileC', operator: 'gte', value: 8 },
          { field: 'pageCount', operator: 'gt', value: 100 },
          { field: 'cawpileE', operator: 'gte', value: 8 },
        ]),
        USER_ID,
      );

      expect(lookups(predicate)).toBe(1);
      const lookupAt = predicate.indexOf('exists (');
      expect(predicate.indexOf('"title"')).toBeLessThan(lookupAt);
      expect(predicate.indexOf('"page_count"')).toBeGreaterThan(lookupAt);
    });

    it('gives each nested group its own lookup', () => {
      const { predicate } = compileWhere(
        group('AND', [
          { field: 'cawpileKind', operator: 'eq', value: 'fiction' },
          group('OR', [
            { field: 'cawpileC', operator: 'gte', value: 9 },
            { field: 'cawpileA', operator: 'gte', value: 9 },
          ]),
        ]),
        USER_ID,
      );

      expect(lookups(predicate)).toBe(2);
    });

    it('reads a rule sent without its type as a rule, as it does for every other field', () => {
      const filter = {
        type: 'group',
        join: 'AND',
        rules: [
          { field: 'cawpileScore', operator: 'lt', value: 3 },
          { type: 'rule', field: 'cawpileC', operator: 'gte', value: 8 },
        ],
      } as unknown as GroupRule;
      const { predicate, params } = compileWhere(filter, USER_ID);

      expect(predicate).toBe(
        `exists ((select 1 from "user_book_ratings" where (${ROW_SCOPE} and ("user_book_ratings"."cawpile_score_tenths" < $3 and "user_book_ratings"."cawpile_c" >= $4))))`,
      );
      expect(params).toEqual([USER_ID, 30, 8]);
    });

    it('scopes every lookup to the requesting reader', () => {
      const { predicate, params } = compileWhere(
        group('OR', [
          { field: 'cawpileScore', operator: 'isEmpty' },
          { field: 'cawpileScore', operator: 'gte', value: 9 },
        ]),
        42,
      );

      expect(predicate.match(/"user_book_ratings"\."user_id" = \$\d/g)).toHaveLength(2);
      expect(params.filter((param) => param === 42)).toHaveLength(2);
    });
  });

  it.each(['cawpileScore', 'cawpileKind', 'cawpileL'])('refuses %s without an authenticated user', (field) => {
    const value = field === 'cawpileKind' ? 'fiction' : 8;
    expect(() => compileWhere(group('AND', [{ field, operator: 'eq', value }]), undefined)).toThrow(
      new BadRequestException(`${field} filter requires an authenticated user`),
    );
  });

  it.each([
    { field: 'cawpileC', operator: 'gte', value: 8.5 },
    { field: 'cawpileC', operator: 'gte', value: '8' },
    { field: 'cawpileC', operator: 'between', value: 2 },
    { field: 'cawpileScore', operator: 'gte', value: 8.65 },
    { field: 'cawpileScore', operator: 'eq', value: 11 },
    { field: 'cawpileKind', operator: 'eq', value: 'poetry' },
    { field: 'cawpileKind', operator: 'isEmpty' },
    { field: 'cawpileE', operator: 'contains', value: 8 },
  ] as RuleInput[])('refuses $field $operator $value rather than guessing', (rule) => {
    expect(() => compileRule(rule)).toThrow(BadRequestException);
  });
});

describe('CAWPILE sorts', () => {
  const dialect = new PgDialect();
  const orderBy = (field: (typeof CAWPILE_SORT_FIELDS)[number], dir: 'asc' | 'desc', userId: number | undefined) =>
    new BookSortBuilder().build([{ field, dir }], userId).map((part) => dialect.sqlToQuery(part));

  it.each(CAWPILE_SORT_FIELDS.flatMap((field) => (['asc', 'desc'] as const).map((dir) => [field, dir] as const)))(
    '%s %s reads the rating row of the requesting reader with unscored books last, then the id',
    (field, dir) => {
      const column = field === 'cawpileScore' ? 'cawpile_score_tenths' : `cawpile_${field.slice(-1).toLowerCase()}`;
      const [primary, tieBreak] = orderBy(field, dir, USER_ID);

      expect(primary?.sql).toBe(
        `(SELECT ubr.${column} FROM user_book_ratings ubr WHERE ubr.book_id = books.id AND ubr.user_id = $1) ${dir.toUpperCase()} NULLS LAST`,
      );
      expect(primary?.params).toEqual([USER_ID]);
      expect(tieBreak?.sql).toBe('"books"."id" ASC');
    },
  );

  it.each(CAWPILE_SORT_FIELDS)('refuses %s without an authenticated user', (field) => {
    expect(() => orderBy(field, 'desc', undefined)).toThrow(new BadRequestException(`${field} sort requires an authenticated user`));
  });

  it('keeps the CAWPILE level below an earlier sort level', () => {
    const parts = new BookSortBuilder()
      .build(
        [
          { field: 'rating', dir: 'desc' },
          { field: 'cawpileScore', dir: 'desc' },
        ],
        USER_ID,
      )
      .map((part) => dialect.sqlToQuery(part).sql);

    expect(parts).toHaveLength(3);
    expect(parts[0]).toContain('ubr.rating');
    expect(parts[1]).toContain('ubr.cawpile_score_tenths');
  });
});
