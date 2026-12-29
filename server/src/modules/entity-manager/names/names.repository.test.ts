import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

import { NamesRepository } from './names.repository';

const dialect = new PgDialect();
const render = (statement: unknown) => {
  const query = dialect.sqlToQuery(statement as SQL);
  return { sql: query.sql.replace(/\s+/g, ' ').trim(), params: query.params };
};

function makeTx(answer: (sql: string) => unknown[] = () => []) {
  const execute = vi.fn((statement: unknown) => Promise.resolve({ rows: answer(render(statement).sql) }));
  return { tx: { execute } as never, statements: () => execute.mock.calls.map(([statement]) => render(statement)) };
}

describe('NamesRepository', () => {
  const repository = new NamesRepository({} as never);

  describe('restoreSeries', () => {
    // Series 2 was merged into series 1. Book 10 was in series 9 before, and in series 2 after that.
    const memberships = [
      { book_id: 10, series_id: 9, display_order: 0 },
      { book_id: 10, series_id: 2, display_order: 1 },
    ];
    const snapshot = {
      target: { id: 1 },
      sources: [{ id: 2, name: 'S', normalized_name: 's', kind: 'books' }],
      relations: memberships,
      targetBooks: [],
      filters: [],
      targetFilters: [],
      apart: [],
    };

    it('puts the book in its other series back in the places it had, after the merged ones', async () => {
      const { tx, statements } = makeTx((sql) => (sql.startsWith('SELECT id,') ? [{ id: 2, known: 's', group: 'books' }] : []));

      await expect(repository.restoreSeries(1, snapshot as never, tx)).resolves.toEqual([10]);

      const writes = statements().filter((statement) => statement.sql.includes('book_series_memberships'));
      expect(writes.map((statement) => statement.sql.split(' ')[0])).toEqual(['DELETE', 'UPDATE', 'INSERT', 'UPDATE']);
      const [, , insert, placeBack] = writes;
      expect(JSON.parse(insert!.params.at(-1) as string)).toEqual([memberships[1]]);
      expect(placeBack!.sql).toContain('SET display_order = kept.display_order');
      expect(placeBack!.sql).toContain('NOT (membership.series_id = ANY(');
      expect(JSON.parse(placeBack!.params[0] as string)).toEqual(memberships);
      expect(placeBack!.params[1]).toEqual([1, 2]);
    });
  });

  describe('restoreSplit', () => {
    // "Fiction / Crime" (5) was split into "Fiction" (1), which book 10 had already, and "Crime" (6).
    const filterRow = { user_id: 3, filter_type: 'exclude', genre_id: 5 };
    const snapshot = {
      source: { id: 5, name: 'Fiction / Crime' },
      relations: [
        { book_id: 10, genre_id: 5 },
        { book_id: 11, genre_id: 5 },
        { book_id: 10, genre_id: 1 },
      ],
      filters: [filterRow],
      apart: [],
      pieces: [
        { id: 1, created: false },
        { id: 6, created: true },
      ],
    };
    const answers = (present: boolean) => (sql: string) => {
      if (sql.startsWith('SELECT 1 FROM genres')) return present ? [{}] : [];
      if (sql.startsWith('INSERT INTO genres')) return [{ id: 5 }];
      return sql.startsWith('DELETE FROM genres') ? [{ id: 6 }] : [];
    };

    it('takes the new names off only where the split put them, and removes only the ones it made', async () => {
      const { tx, statements } = makeTx(answers(true));

      await expect(repository.restoreSplit('genre', snapshot as never, tx)).resolves.toEqual({ bookIds: [10, 11], removedIds: [6] });

      const [takeOff, putBack] = statements().filter((statement) => /^(DELETE FROM|INSERT INTO) book_genres/.test(statement.sql));
      expect(takeOff!.sql).toContain('AND NOT EXISTS (SELECT 1 FROM jsonb_populate_recordset(NULL::book_genres');
      expect(takeOff!.params).toEqual([[10, 11], [1, 6], JSON.stringify(snapshot.relations)]);
      expect(JSON.parse(putBack!.params.at(-1) as string)).toEqual(snapshot.relations.slice(0, 2));
      const removal = statements().find((statement) => statement.sql.startsWith('DELETE FROM genres'))!;
      expect(removal.params).toEqual([[6]]);
      expect(removal.sql).toContain('NOT EXISTS (SELECT 1 FROM book_genres r');
      expect(removal.sql).toContain('NOT EXISTS (SELECT 1 FROM user_content_filter_genres f');
    });

    it('gives an account its filter back and takes away the ones the split added', async () => {
      const { tx, statements } = makeTx(answers(true));

      await repository.restoreSplit('genre', snapshot as never, tx);

      const [takeOff, putBack] = statements().filter((statement) => /^(DELETE FROM|INSERT INTO) user_content_filter_genres/.test(statement.sql));
      expect(takeOff!.params[0]).toEqual([1, 6]);
      expect(JSON.parse(putBack!.params.at(-1) as string)).toEqual([filterRow]);
    });

    it('changes nothing when none of the names it became is left', async () => {
      const { tx, statements } = makeTx(answers(false));

      await expect(repository.restoreSplit('genre', snapshot as never, tx)).resolves.toBeNull();

      expect(statements()).toHaveLength(1);
    });

    it('puts the authors of a book back in the order they had', async () => {
      const authors = {
        ...snapshot,
        relations: [
          { book_id: 10, author_id: 5, display_order: 0 },
          { book_id: 10, author_id: 9, display_order: 1 },
        ],
        filters: [],
      };
      const { tx, statements } = makeTx((sql) => {
        if (sql.startsWith('SELECT 1 FROM authors')) return [{}];
        return sql.startsWith('INSERT INTO authors') ? [{ id: 5 }] : [];
      });

      await repository.restoreSplit('author', authors as never, tx);

      const order = statements().find((statement) => statement.sql.startsWith('UPDATE book_authors'))!;
      expect(JSON.parse(order.params[0] as string)).toEqual(authors.relations);
    });
  });

  describe('restoreValues', () => {
    it('gives a value back only to books in the editable libraries that still carry the merged one', async () => {
      const { tx, statements } = makeTx((sql) => (sql.startsWith('UPDATE') ? [{ bookId: 8 }] : []));

      await expect(repository.restoreValues('publisher', 'Tor', [{ value: 'Tor Books', bookIds: [8, 9] }], [1, 2], tx)).resolves.toEqual([8]);

      const [update] = statements();
      expect(update!.sql).toMatch(/WHERE book_id IN \(SELECT .* WHERE .* = ANY\(\$2::int\[\]\) AND .*library_id.* = ANY\(\$3::int\[\]\)\)/);
      expect(update!.params).toEqual(['Tor Books', [8, 9], [1, 2], 'Tor']);
    });
  });
});
