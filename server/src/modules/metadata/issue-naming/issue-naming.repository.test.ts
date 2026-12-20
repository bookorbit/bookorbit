import { createCapturingDb } from '../../../common/test-utils/capture-sql-db';
import { IssueNamingRepository, type IssueWrite } from './issue-naming.repository';

function makeRepository() {
  const { db, queries } = createCapturingDb();
  const repository = new IssueNamingRepository(db as never);
  const statements = () => queries.map(({ sql, params }) => ({ sql: sql.replace(/\s+/g, ' ').trim(), params }));
  return { repository, statements };
}

const date = { publishedDate: '1928-07-01', publishedYear: 1928, publishedDatePrecision: 'month' as const, issueEndDate: null };

describe('IssueNamingRepository', () => {
  it('finds a magazine by its name, else by the folder name it had before a rename', async () => {
    const { repository, statements } = makeRepository();

    await repository.findMagazine('edge');

    const [query] = statements();
    expect(query!.sql).toContain(
      `"book_series"."kind" = $1 and ("book_series"."normalized_name" = $2 or "book_series"."issue_naming" -> 'folderNames' ? $3)`,
    );
    expect(query!.sql).toContain(
      'order by EXISTS (SELECT 1 FROM "book_series_memberships" WHERE "book_series_memberships"."series_id" = "book_series"."id") DESC, ("book_series"."normalized_name" = $4) DESC, "book_series"."id" asc limit $5',
    );
    expect(query!.params).toEqual(['periodical', 'edge', 'edge', 'edge', 1]);
  });

  it('finds only magazines, by id, by book and among those a pass waits for', async () => {
    const { repository, statements } = makeRepository();

    await expect(repository.findMagazineById(42)).resolves.toBeNull();
    await expect(repository.findMagazineIdOfBook(7)).resolves.toBeNull();
    await expect(repository.findPendingMagazineIds()).resolves.toEqual([]);

    const queries = statements();
    expect(queries).toHaveLength(3);
    for (const { sql, params } of queries) {
      expect(sql).toContain('"book_series"."kind" = $');
      expect(params).toContain('periodical');
    }
    expect(queries[2]!.sql).toContain(`"book_series"."issue_naming" @> '{"pending": true}'`);
  });

  it('merges what it stores about names into what is there', async () => {
    const { repository, statements } = makeRepository();

    await repository.updateNaming(42, { read: { 'NN-YYYY': null }, pending: false });

    const [update] = statements();
    expect(update!.sql).toContain(`"issue_naming" = coalesce("book_series"."issue_naming", '{}'::jsonb) || $1::jsonb`);
    expect(update!.params).toContain('{"read":{"NN-YYYY":null},"pending":false}');
  });

  it('reads the names of issues whose first series is the magazine, page by page', async () => {
    const { repository, statements } = makeRepository();

    await repository.findIssueNames(42, 100, 1_000);

    const [query] = statements();
    expect(query!.sql).toContain(
      'where ("book_series_memberships"."series_id" = $1 and "book_series_memberships"."display_order" = $2 and "book_series_memberships"."book_id" > $3) order by "book_series_memberships"."book_id" asc limit $4',
    );
    expect(query!.params).toEqual([42, 0, 100, 1_000]);
  });

  it('asks nothing for no libraries and no books', async () => {
    const { repository, statements } = makeRepository();

    expect((await repository.findRules([])).size).toBe(0);
    expect(await repository.findIssueNamesByBookIds(42, [])).toEqual([]);
    expect(await repository.writeIssues(42, [])).toEqual([]);

    expect(statements()).toEqual([]);
  });

  describe('writeIssues', () => {
    async function write(writes: IssueWrite[]) {
      const { repository, statements } = makeRepository();
      const bookIds = await repository.writeIssues(42, writes);
      return { bookIds, queries: statements() };
    }

    it('writes dates, then places the issues by them and touches their books, as one transaction', async () => {
      const { bookIds, queries } = await write([{ bookId: 1, date }]);

      expect(bookIds).toEqual([1]);
      expect(queries.map(({ sql }) => sql.split(' ').slice(0, 2).join(' '))).toEqual([
        'begin',
        'UPDATE book_metadata',
        'WITH issue',
        'update "books"',
        'commit',
      ]);
      expect(queries[1]!.sql).toContain(
        'SET published_date = w.published_date, published_year = w.published_year, published_date_precision = w.precision, issue_end_date = w.end_date',
      );
      expect(queries[1]!.params).toEqual([1, '1928-07-01', 1928, 'month', null]);
    });

    it('writes a number to the membership in this magazine, and to the book only when it is its first series', async () => {
      const { queries } = await write([{ bookId: 1, number: { number: '4', numberEnd: '5' } }]);

      const numbers = queries[1]!;
      expect(numbers.sql).toContain(
        'UPDATE book_series_memberships m SET series_index = w.number, updated_at = now() FROM w WHERE m.book_id = w.book_id AND m.series_id = $4',
      );
      expect(numbers.sql).toContain(
        'SET series_index = CASE WHEN bm.series_id = $5 THEN w.number ELSE bm.series_index END, issue_number_end = w.number_end',
      );
      expect(numbers.params).toEqual([1, '4', '5', 42, 42]);
    });

    it('changes the label only when one is given, so clearing it differs from leaving it', async () => {
      const { queries } = await write([
        { bookId: 1, label: null },
        { bookId: 2, special: true },
        { bookId: 3, label: 'Annual', special: false },
      ]);

      expect(queries[1]!.sql).toContain(
        'SET issue_label = CASE WHEN w.sets_label THEN w.label ELSE bm.issue_label END, issue_special = coalesce(w.special, bm.issue_special)',
      );
      expect(queries[1]!.params).toEqual([1, true, null, null, 2, false, null, true, 3, true, 'Annual', false]);
    });

    it('splits a large magazine into transactions of 500 issues', async () => {
      const { bookIds, queries } = await write(Array.from({ length: 1_001 }, (_, index) => ({ bookId: index + 1, date })));

      expect(bookIds).toHaveLength(1_001);
      expect(queries.filter(({ sql }) => sql === 'begin')).toHaveLength(3);
      const synced = queries.filter(({ sql }) => sql.startsWith('WITH issue')).map(({ params }) => params.length);
      expect(synced).toEqual([500, 500, 1]);
    });
  });
});
