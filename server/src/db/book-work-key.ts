import { sql, type SQL, type SQLWrapper } from 'drizzle-orm';

import { bookLinks, books } from './schema';

/**
 * One key per work: linked editions share their group's key, any other book is its own work.
 * Computed live, so linking or unlinking regroups past reads. Null when `bookId` is null (a read
 * whose book was deleted); callers decide what such a row counts as.
 */
export function workKeySql(bookId: SQLWrapper): SQL<string | null> {
  return sql<string | null>`coalesce('g' || (SELECT bl.group_id FROM book_links bl WHERE bl.book_id = ${bookId}), 'b' || ${bookId})`;
}

/**
 * Works among the books a query counts, for a query that left joins `bookLinks` on the book. Same
 * answer as counting distinct `workKeySql`, without a lookup and a text key per book, so it suits
 * counts over whole libraries. Rows that repeat a book, such as one per file, do not change it.
 */
export const workCountSql = sql<number>`(count(DISTINCT ${books.id}) FILTER (WHERE ${bookLinks.groupId} IS NULL) + count(DISTINCT ${bookLinks.groupId}))::int`;
