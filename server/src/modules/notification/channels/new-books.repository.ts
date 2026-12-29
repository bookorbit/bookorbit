import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { ChannelFactBook, ChannelFactLibrary } from '@bookorbit/types';

import { DB } from '../../../db';
import * as schema from '../../../db/schema';
import { authors, bookAuthors, bookMetadata, books, libraries } from '../../../db/schema';

type Db = NodePgDatabase<typeof schema>;

@Injectable()
export class NewBooksRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  async findExistingLibraryIds(ids: readonly number[]): Promise<Set<number>> {
    if (ids.length === 0) return new Set();
    const rows = await this.db
      .select({ id: libraries.id })
      .from(libraries)
      .where(inArray(libraries.id, [...ids]));
    return new Set(rows.map(({ id }) => id));
  }

  /** Those that are still there and the library each is in now, in the order they came. The ids are one parameter, however many there are. */
  async findPresent(bookIds: readonly number[]): Promise<{ id: number; library: ChannelFactLibrary }[]> {
    return this.db
      .select({ id: books.id, library: { id: libraries.id, name: libraries.name } })
      .from(books)
      .innerJoin(libraries, eq(libraries.id, books.libraryId))
      .where(and(sql`${books.id} = any(${sql.param([...bookIds])}::int[])`, eq(books.status, 'present')))
      .orderBy(asc(books.id));
  }

  async findNames(bookIds: readonly number[]): Promise<Map<number, ChannelFactBook>> {
    if (bookIds.length === 0) return new Map();
    const rows = await this.db
      .select({
        id: books.id,
        title: bookMetadata.title,
        authors: sql<
          string[]
        >`array(select ${authors.name} from ${bookAuthors} inner join ${authors} on ${authors.id} = ${bookAuthors.authorId} where ${bookAuthors.bookId} = ${books.id} order by ${bookAuthors.displayOrder}, ${authors.id})`,
      })
      .from(books)
      .leftJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .where(inArray(books.id, [...bookIds]));
    return new Map(rows.map(({ id, title, authors: names }) => [id, { id, title, author: names.join(', ') || null }]));
  }
}
