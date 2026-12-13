import { type SQL, sql } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

import { createCapturingDb } from '../../common/test-utils/capture-sql-db';
import { bookSeriesMemberships } from '../../db/schema';
import { issueYearFilter, MagazineRepository } from './magazine.repository';
import { magazineIssueOrderBy } from './utils/issue-order-sql';

const EDGE = 42;
const VISIBLE = sql`"books"."library_id" IN (1)`;

const collapse = (text: string) => text.replace(/\s+/g, ' ').trim();

function setup() {
  const { db, queries } = createCapturingDb();
  const sent = () => queries.map((query) => ({ sql: collapse(query.sql), params: query.params }));
  return { repository: new MagazineRepository(db as never), sent };
}

function answering(...answers: object[][]) {
  const statements: string[] = [];
  const execute = vi.fn((statement: SQL) => {
    statements.push(collapse(new PgDialect().sqlToQuery(statement).sql));
    return Promise.resolve({ rows: answers.shift() ?? [] });
  });
  return { repository: new MagazineRepository({ execute } as never), statements };
}

describe('issueYearFilter', () => {
  const render = (year: Parameters<typeof issueYearFilter>[1]) =>
    new PgDialect().sqlToQuery(issueYearFilter(bookSeriesMemberships.seriesOrderDate, year));

  it('asks for a year as a range, which the date index can answer', () => {
    const { sql: text, params } = render(1928);

    expect(text).toBe(
      '"book_series_memberships"."series_order_date" >= make_date($1::int, 1, 1) AND "book_series_memberships"."series_order_date" < make_date($2::int + 1, 1, 1)',
    );
    expect(params).toEqual([1928, 1928]);
  });

  it('asks for the issues without any date', () => {
    expect(render('none').sql).toBe('"book_series_memberships"."series_order_date" IS NULL');
  });
});

describe('MagazineRepository', () => {
  describe('findNewestIssues', () => {
    it('keeps the newest of each magazine in order, and asks again only for those without a date', async () => {
      const { repository, statements } = answering(
        [
          { series_id: EDGE, book_id: 9, has_cover: true },
          { series_id: EDGE, book_id: 8, has_cover: false },
        ],
        [{ series_id: 43, book_id: 3, has_cover: true }],
      );

      const newest = await repository.findNewestIssues([EDGE, 43], VISIBLE);

      expect([...newest]).toEqual([
        [
          EDGE,
          [
            { bookId: 9, hasCover: true },
            { bookId: 8, hasCover: false },
          ],
        ],
        [43, [{ bookId: 3, hasCover: true }]],
      ]);
      expect(statements).toHaveLength(2);
      expect(statements[0]).toContain('ARRAY[$1::int, $2::int]');
      expect(statements[0]).toContain('"series_order_date" IS NOT NULL AND "books"."library_id" IN (1)');
      expect(statements[1]).toContain('ARRAY[$1::int]');
      expect(statements[1]).toContain('"series_order_date" IS NULL AND "books"."library_id" IN (1)');
    });

    it('does not ask twice when every magazine has a date, nor at all without magazines', async () => {
      const dated = answering([{ series_id: EDGE, book_id: 9, has_cover: true }]);
      await dated.repository.findNewestIssues([EDGE], VISIBLE);
      expect(dated.statements).toHaveLength(1);

      const none = answering();
      expect((await none.repository.findNewestIssues([], VISIBLE)).size).toBe(0);
      expect(none.statements).toHaveLength(0);
    });
  });

  describe('findNewestCovers', () => {
    it('looks past issues without a cover, and asks nothing for a magazine whose newest all have one', async () => {
      const { repository, statements } = answering([{ series_id: 43, book_id: 2, has_cover: true }]);
      const newest = new Map([
        [EDGE, [{ bookId: 9, hasCover: true }]],
        [43, [{ bookId: 3, hasCover: false }]],
      ]);

      expect([...(await repository.findNewestCovers(newest, VISIBLE))]).toEqual([
        [EDGE, [9]],
        [43, [2]],
      ]);
      expect(statements).toHaveLength(1);
      expect(statements[0]).toContain('"book_metadata"."cover_source" is not null');
    });
  });

  describe('findIssueGroups', () => {
    it('reads the issues of a year back from one row', async () => {
      const { repository } = answering([
        { year: 1928, book_ids: [11, 12, 13], statuses: 'rgu', covers: '101', specials: 1, precise_dates: 2 },
        { year: null, book_ids: [20], statuses: 'u', covers: '0', specials: 0, precise_dates: 0 },
      ]);

      await expect(repository.findIssueGroups({ seriesId: EDGE, userId: 7, visible: VISIBLE, collapseLinked: false })).resolves.toEqual([
        {
          year: 1928,
          bookIds: [11, 12, 13],
          statuses: ['read', 'reading', 'unread'],
          hasCover: [true, false, true],
          specialCount: 1,
          preciseDateCount: 2,
        },
        { year: null, bookIds: [20], statuses: ['unread'], hasCover: [false], specialCount: 0, preciseDateCount: 0 },
      ]);
    });

    it('folds linked editions only when asked to, and reads only what is visible', async () => {
      const { repository, statements } = answering();

      await repository.findIssueGroups({ seriesId: EDGE, userId: 7, visible: VISIBLE, collapseLinked: false });
      await repository.findIssueGroups({ seriesId: EDGE, userId: 7, visible: VISIBLE, collapseLinked: true });

      expect(statements[0]).toMatch(/^WITH issue AS/);
      expect(statements[1]).toContain('link_members');
      for (const statement of statements) expect(statement).toContain('AND "books"."library_id" IN (1)');
    });
  });

  describe('the dates window', () => {
    const page = { seriesId: EDGE, libraryIds: [1, 2], visible: VISIBLE, page: 2, size: 50 };

    it('lists undated issues in file order and every issue in date order', async () => {
      const { repository, sent } = setup();

      await repository.findIssueFiles({ ...page, scope: 'undated' });
      await repository.findIssueFiles({ ...page, scope: 'all' });

      const [undated, all] = sent().map((query) => query.sql.split(' order by '));
      expect(undated![0]).toContain('"series_order_date" is null');
      expect(undated![1]).toContain('"book_files"."rel_path"');
      expect(all![0]).not.toContain('"series_order_date" is null');
      const seriesOrder = new PgDialect().sqlToQuery(sql.join(magazineIssueOrderBy(bookSeriesMemberships, 'ASC'), sql`, `)).sql;
      expect(all![1]).toContain(`${collapse(seriesOrder)}, "books"."id" asc`);
      expect(sent().map((query) => query.params)).toEqual([
        [EDGE, 1, 2, 50, 100],
        [EDGE, 1, 2, 50, 100],
      ]);
    });

    it('counts and checks only issues of this magazine in the libraries given', async () => {
      const { repository, sent } = setup();

      await repository.countIssues(EDGE, [1, 2], VISIBLE);
      await repository.findEditableIssueIds(EDGE, [5, 6], [1, 2], VISIBLE);
      await repository.findUndatedIssueIds(EDGE, [1, 2], VISIBLE, 5_000);

      for (const query of sent()) {
        expect(query.sql).toContain('"book_series_memberships"."series_id" = $1');
        expect(query.sql).toMatch(/"books"\."library_id" in \(\$\d, \$\d\)/);
        expect(query.sql).toContain('"books"."library_id" IN (1)');
      }
      expect(sent().map((query) => query.params)).toEqual([
        [EDGE, 1, 2],
        [EDGE, 5, 6, 1, 2],
        [EDGE, 1, 2, 5_000],
      ]);
    });

    it('lets nothing be edited without a book or a library, and asks nobody', async () => {
      const { repository, sent } = setup();

      await expect(repository.findEditableIssueIds(EDGE, [], [1], VISIBLE)).resolves.toEqual([]);
      await expect(repository.findEditableIssueIds(EDGE, [5], [], VISIBLE)).resolves.toEqual([]);
      expect(sent()).toEqual([]);
    });
  });

  it('reads status and progress of the asking user only', async () => {
    const { repository, sent } = setup();

    await repository.findIssues([EDGE], [5], 7);
    await repository.findReadingIssueId(EDGE, 7, VISIBLE);

    for (const { sql: text, params } of sent()) {
      expect(text).toMatch(/"user_book_status"\."user_id" = \$\d/);
      expect(text).toMatch(/"reading_progress"\."user_id" = \$\d/);
      expect(params.filter((param) => param === 7)).toHaveLength(2);
    }
  });
});
