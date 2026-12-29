import { Inject, Injectable } from '@nestjs/common';
import { type SQL, and, count, eq, inArray, or, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { ContentFilterRules } from '@bookorbit/types';

import { DB } from '../../db';
import * as schema from '../../db/schema';
import { books, collectionBooks, collections } from '../../db/schema';
import { buildContentFilterClauses } from '../../common/utils/content-filter-sql.utils';

type Db = NodePgDatabase<typeof schema>;

@Injectable()
export class OpdsCollectionRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  findById(id: number) {
    return this.db.select({ userId: collections.userId, isPublic: collections.isPublic }).from(collections).where(eq(collections.id, id)).limit(1);
  }

  // bookClauses narrow which member books a collection's count includes, never which collections list.
  // A null accessibleLibraryIds means every library is visible.
  findVisibleForUser(
    userId: number,
    accessibleLibraryIds: number[] | null,
    isSuperuser: boolean,
    contentFilters?: ContentFilterRules,
    bookClauses: SQL[] = [],
  ) {
    const libraryAccess =
      accessibleLibraryIds === null ? undefined : accessibleLibraryIds.length === 0 ? sql`false` : inArray(books.libraryId, accessibleLibraryIds);
    const filterClauses = !isSuperuser && contentFilters ? buildContentFilterClauses(contentFilters, this.db) : [];

    return this.db
      .select({ id: collections.id, name: collections.name, bookCount: sql<number>`count(${books.id})::int` })
      .from(collections)
      .leftJoin(collectionBooks, eq(collectionBooks.collectionId, collections.id))
      .leftJoin(books, and(eq(books.id, collectionBooks.bookId), eq(books.status, 'present'), libraryAccess, ...filterClauses, ...bookClauses))
      .where(this.visibleForUser(userId))
      .groupBy(collections.id)
      .orderBy(collections.name);
  }

  async countVisibleForUser(userId: number): Promise<number> {
    const [row] = await this.db.select({ total: count() }).from(collections).where(this.visibleForUser(userId));
    return Number(row?.total ?? 0);
  }

  findVisibleNames(userId: number) {
    return this.db
      .select({ id: collections.id, name: collections.name })
      .from(collections)
      .where(this.visibleForUser(userId))
      .orderBy(collections.name);
  }

  /** Which of the given books are in which collections this user can see. */
  findVisibleMemberships(userId: number, bookIds: number[]) {
    return this.db
      .select({ bookId: collectionBooks.bookId, collectionId: collectionBooks.collectionId })
      .from(collectionBooks)
      .innerJoin(collections, eq(collections.id, collectionBooks.collectionId))
      .where(and(inArray(collectionBooks.bookId, bookIds), this.visibleForUser(userId)))
      .orderBy(collectionBooks.bookId, collectionBooks.collectionId);
  }

  private visibleForUser(userId: number) {
    return or(eq(collections.userId, userId), eq(collections.isPublic, true))!;
  }
}
