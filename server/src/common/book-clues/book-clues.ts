import { and, eq, inArray, ne, or, sql, type SQL } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { ContentFilterRules } from '@bookorbit/types';

import * as schema from '../../db/schema';
import { bookMetadata, books } from '../../db/schema';
import { canonicalIsbn13, isbn10FromIsbn13 } from '../text-match/isbn-normalize';
import { buildContentFilterClauses } from '../utils/content-filter-sql.utils';

/** Finding the book somebody means by what it is called: the ISBNs, title and author an imported file names. */

type Db = NodePgDatabase<typeof schema>;

const ID_BATCH = 1_000;
/** Books sharing one title that are still compared by author. "Poems" can be on a shelf many times. */
const HITS_PER_TITLE = 200;

/** The books an account can open: library access plus content rules, as book routes check them. */
export interface BookAccessScope {
  libraryIds: number[];
  contentFilters?: ContentFilterRules;
}

export interface BookTitleHit {
  /** Which of the titles asked about, by its place in the list. */
  at: number;
  bookId: number;
  /** 2: the whole title is the same. 1: one title is the other without its subtitle or bracketed part. */
  tier: number;
}

/** Comparable form of a title: no case, accents, punctuation or doubled spaces. Both sides go through it, so they cannot drift. */
function titleKey(value: SQL): SQL {
  return sql`btrim(regexp_replace(lower(public.bookorbit_unaccent(${value})), '[[:space:][:punct:]]+', ' ', 'g'))`;
}

/** The same without bracketed parts and anything after a colon or semicolon: "Walden; or, Life in the Woods" is "walden". */
function shortTitleKey(value: SQL): SQL {
  return titleKey(sql`regexp_replace(regexp_replace(${value}, '[([][^])]*[])]', ' ', 'g'), '[:;].*$', '')`);
}

export function openableBooks(db: Db, access: BookAccessScope): SQL {
  if (access.libraryIds.length === 0) return sql`false`;
  return and(
    inArray(books.libraryId, access.libraryIds),
    ne(books.status, 'processing'),
    ...(access.contentFilters ? buildContentFilterClauses(access.contentFilters, db) : []),
  )!;
}

/** Books holding any of these ISBN-13s, or the ISBN-10 of one, as `[isbn13, bookId]`. */
export async function booksByIsbn(db: Db, access: BookAccessScope, isbns: readonly string[]): Promise<[string, number][]> {
  const hits: [string, number][] = [];
  for (let start = 0; start < isbns.length; start += ID_BATCH) {
    const isbn13s = isbns.slice(start, start + ID_BATCH);
    const isbn10s = isbn13s.map((isbn) => isbn10FromIsbn13(isbn)).filter((isbn) => isbn !== undefined);
    const rows = await db
      .select({ bookId: books.id, isbn13: bookMetadata.isbn13, isbn10: bookMetadata.isbn10 })
      .from(bookMetadata)
      .innerJoin(books, eq(books.id, bookMetadata.bookId))
      .where(
        and(
          openableBooks(db, access),
          or(inArray(bookMetadata.isbn13, isbn13s), isbn10s.length > 0 ? inArray(bookMetadata.isbn10, isbn10s) : undefined),
        ),
      );
    const asked = new Set(isbn13s);
    for (const row of rows) {
      const own = new Set([canonicalIsbn13(row.isbn13), canonicalIsbn13(row.isbn10)]);
      for (const isbn of own) if (isbn && asked.has(isbn)) hits.push([isbn, row.bookId]);
    }
  }
  return hits;
}

/** Books whose title is one of these, or one of these with or without a subtitle. Reads the shelf once for the whole list. */
export async function booksByTitle(db: Db, access: BookAccessScope, titles: readonly string[]): Promise<BookTitleHit[]> {
  if (titles.length === 0) return [];
  const result = await db.execute<{ at: number; book_id: number; tier: number }>(sql`
    with wanted as materialized (
      select (t.position - 1)::int as at, ${titleKey(sql`t.title`)} as full_key, ${shortTitleKey(sql`t.title`)} as short_key
      from jsonb_array_elements_text(${JSON.stringify(titles)}::jsonb) with ordinality as t(title, position)
    ),
    shelf as materialized (
      select ${books.id} as book_id, ${titleKey(sql`${bookMetadata.title}`)} as full_key, ${shortTitleKey(sql`${bookMetadata.title}`)} as short_key,
        ${titleKey(sql`concat_ws(' ', ${bookMetadata.title}, ${bookMetadata.subtitle})`)} as long_key
      from ${books} inner join ${bookMetadata} on ${bookMetadata.bookId} = ${books.id}
      where ${bookMetadata.title} is not null and ${openableBooks(db, access)}
    ),
    hits as (
      select w.at, s.book_id, 2 as tier from wanted w inner join shelf s on s.full_key = w.full_key where w.full_key <> ''
      union all
      select w.at, s.book_id, 2 from wanted w inner join shelf s on s.long_key = w.full_key where w.full_key <> ''
      union all
      select w.at, s.book_id, 1 from wanted w inner join shelf s on s.short_key = w.full_key where w.full_key <> ''
      union all
      select w.at, s.book_id, 1 from wanted w inner join shelf s on s.full_key = w.short_key where w.short_key <> ''
    ),
    best as (
      select at, book_id, max(tier) as tier from hits group by at, book_id
    )
    select at, book_id, tier
    from (select *, row_number() over (partition by at order by tier desc, book_id) as place from best) as ranked
    where place <= ${HITS_PER_TITLE}
  `);
  return result.rows.map((row) => ({ at: Number(row.at), bookId: Number(row.book_id), tier: Number(row.tier) }));
}
