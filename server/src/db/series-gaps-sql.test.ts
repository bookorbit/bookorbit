import { PgDialect } from 'drizzle-orm/pg-core';

import { seriesHasGapsSql } from './series-gaps-sql';

describe('seriesHasGapsSql', () => {
  it('never finds a gap in a magazine, whatever its numbers say', () => {
    const { sql } = new PgDialect().sqlToQuery(seriesHasGapsSql());
    const text = sql.replace(/\s+/g, ' ');

    const test = /^\("book_series"\."kind" = 'books' AND \((.*)\)\)$/.exec(text)?.[1];
    expect(test).toContain(' OR ');
    expect(test).not.toContain('"book_series"."kind"');
  });
});
