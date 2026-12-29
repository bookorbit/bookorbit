import { Injectable } from '@nestjs/common';
import type { SQL } from 'drizzle-orm';

import type { BookListingKind, BookListingRef, BookQuery, SortSpec } from '@bookorbit/types';

import type { RequestUser } from '../../common/types/request-user';

/** What the reader narrows and orders a listing by, on top of what the listing itself holds. */
export type BookListingQuery = Pick<BookQuery, 'filter' | 'q' | 'sort'>;

export interface ResolvedBookListing {
  /** The listing's own books as this reader sees them, with the query on top. */
  where: SQL;
  /** The order asked for, or the listing's own default. */
  sort: SortSpec[];
  /** Set for a collection, whose member order `collectionOrder` sorts by. */
  defaultCollectionId?: number;
}

/** Answers null when the reader can see nothing in the listing, and throws when they may not open it. */
export type BookListingResolver<K extends BookListingKind = BookListingKind> = (
  ref: Extract<BookListingRef, { kind: K }>,
  user: RequestUser,
  query: BookListingQuery,
) => Promise<ResolvedBookListing | null>;

/**
 * Turns a listing a request names into the books its page shows. Each feature module registers its
 * own kind in `onModuleInit`, since those modules import this one and cannot be imported back.
 */
@Injectable()
export class BookListingRegistry {
  private readonly resolvers = new Map<BookListingKind, BookListingResolver>();

  register<K extends BookListingKind>(kind: K, resolver: BookListingResolver<K>): void {
    if (this.resolvers.has(kind)) throw new Error(`Book listing ${kind} is registered twice`);
    this.resolvers.set(kind, (ref, user, query) => resolver(ref as Extract<BookListingRef, { kind: K }>, user, query));
  }

  async resolve(ref: BookListingRef, user: RequestUser, query: BookListingQuery): Promise<ResolvedBookListing | null> {
    const resolver = this.resolvers.get(ref.kind);
    if (!resolver) throw new Error(`Book listing ${ref.kind} is not registered`);
    return resolver(ref, user, query);
  }
}
