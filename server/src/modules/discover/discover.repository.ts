import { Inject, Injectable } from '@nestjs/common';
import {
  MetadataProviderKey,
  type DiscoverReason,
  type DiscoveryHideReason,
  type DiscoveryMute,
  type DiscoveryMuteKind,
  type MetadataCandidate,
} from '@bookorbit/types';
import { and, desc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { DB } from '../../db';
import * as schema from '../../db/schema';
import {
  books,
  bookMetadata,
  bookLinks,
  collectionBooks,
  discoveryDismissals,
  discoverySeedExclusions,
  discoveryMutes,
  discoverySaved,
  userBookRatings,
  userBookStatus,
  type StoredDiscoveryWork,
} from '../../db/schema';
import { discoveryTitleSql } from '../../common/utils/metadata-text-normalize.utils';
import { isbn10FromIsbn13 } from '../../common/text-match/isbn-normalize';
import { authorsAgree } from '../../common/text-match/author-match';
import { discoveryTitle } from '../../common/text-match/discovery-work';
import { openableBooks, type BookAccessScope } from '../../common/book-clues/book-clues';
import { isJsonbStorable } from '../../common/utils/jsonb-value.utils';

const SOURCE_LIMIT = 48;
const firstAuthor = sql<string | null>`(
  select a.name from book_authors ba join authors a on a.id = ba.author_id
  where ba.book_id = ${books.id} order by ba.display_order, a.id limit 1
)`;

@Injectable()
export class DiscoverRepository {
  constructor(@Inject(DB) private readonly db: NodePgDatabase<typeof schema>) {}

  private sources(access: BookAccessScope) {
    return this.db
      .select({
        bookId: books.id,
        libraryId: books.libraryId,
        title: sql<string>`${bookMetadata.title}`,
        author: firstAuthor,
        asin: bookMetadata.audibleId,
        goodreadsId: bookMetadata.goodreadsId,
        series: bookMetadata.seriesName,
        language: bookMetadata.language,
        groupId: bookLinks.groupId,
      })
      .from(books)
      .innerJoin(
        bookMetadata,
        and(eq(bookMetadata.bookId, books.id), isNotNull(bookMetadata.title), openableBooks(this.db, access), eq(books.status, 'present')),
      )
      .leftJoin(bookLinks, eq(bookLinks.bookId, books.id));
  }

  async book(id: number, access: BookAccessScope) {
    const [book] = await this.sources(access).where(eq(books.id, id));
    return book;
  }

  /** Books the reader asked Discover not to start from. A hand-picked book ignores this. */
  private startable(userId: number) {
    return sql`not exists (
      select 1 from ${discoverySeedExclusions}
      where ${discoverySeedExclusions.userId} = ${userId} and ${discoverySeedExclusions.bookId} = ${books.id}
    )`;
  }

  /** In the order given; ids the reader cannot open are left out. */
  async byIds(ids: number[], access: BookAccessScope, startableFor?: number) {
    if (!ids.length) return [];
    const rows = await this.sources(access).where(and(inArray(books.id, ids), startableFor ? this.startable(startableFor) : undefined));
    const place = new Map(ids.map((id, index) => [id, index]));
    return rows.sort((a, b) => place.get(a.bookId)! - place.get(b.bookId)!);
  }

  /** The first books of a collection in its own order. The caller has checked the reader may open it. */
  collection(collectionId: number, access: BookAccessScope, userId: number) {
    return this.sources(access)
      .innerJoin(collectionBooks, and(eq(collectionBooks.bookId, books.id), eq(collectionBooks.collectionId, collectionId)))
      .where(this.startable(userId))
      .orderBy(collectionBooks.position, books.id)
      .limit(SOURCE_LIMIT);
  }

  dashboard(userId: number, access: BookAccessScope, kind: Extract<DiscoverReason['kind'], 'favorite' | 'finished' | 'library'>) {
    const stars = sql`coalesce(${userBookRatings.ratingExact}, ${userBookRatings.rating})`;
    const filter = {
      favorite: sql`${stars} >= 4`,
      finished: and(eq(userBookStatus.status, 'read'), isNotNull(userBookStatus.finishedAt)),
      library: undefined,
    };
    const order = { favorite: userBookRatings.updatedAt, finished: userBookStatus.finishedAt, library: books.addedAt };
    return this.sources(access)
      .leftJoin(userBookRatings, and(eq(userBookRatings.bookId, books.id), eq(userBookRatings.userId, userId)))
      .leftJoin(userBookStatus, and(eq(userBookStatus.bookId, books.id), eq(userBookStatus.userId, userId)))
      .where(
        and(
          sql`${userBookStatus.status} is distinct from 'abandoned'`,
          sql`(${stars} is null or ${stars} >= 3)`,
          filter[kind],
          this.startable(userId),
        ),
      )
      .orderBy(desc(order[kind]), desc(books.id))
      .limit(SOURCE_LIMIT);
  }

  /** Hiding a work takes it off the Saved list: a reader never sees it in both. */
  async setDismissal(userId: number, workHash: string, hide: { reason: DiscoveryHideReason; work: StoredDiscoveryWork | null } | null) {
    const mine = (table: typeof discoveryDismissals | typeof discoverySaved) => and(eq(table.userId, userId), eq(table.workHash, workHash));
    if (!hide) {
      await this.db.delete(discoveryDismissals).where(mine(discoveryDismissals));
      return;
    }
    await this.db.transaction(async (tx) => {
      await tx
        .insert(discoveryDismissals)
        .values({ userId, workHash, reason: hide.reason, work: hide.work })
        .onConflictDoUpdate({
          target: [discoveryDismissals.userId, discoveryDismissals.workHash],
          set: { reason: hide.reason, work: sql`coalesce(excluded.work, ${discoveryDismissals.work})`, createdAt: sql`now()` },
        });
      await tx.delete(discoverySaved).where(mine(discoverySaved));
    });
  }

  /** Newest first. Rows hidden before works were kept have nothing to show, so they are left out. */
  async hiddenWorks(userId: number, offset: number, limit: number) {
    return this.db
      .select({ reason: discoveryDismissals.reason, work: discoveryDismissals.work, createdAt: discoveryDismissals.createdAt })
      .from(discoveryDismissals)
      .where(and(eq(discoveryDismissals.userId, userId), isNotNull(discoveryDismissals.work)))
      .orderBy(desc(discoveryDismissals.createdAt), desc(discoveryDismissals.workHash))
      .offset(offset)
      .limit(limit);
  }

  async clearDismissals(userId: number) {
    await this.db.delete(discoveryDismissals).where(eq(discoveryDismissals.userId, userId));
  }

  async setSeedExclusion(userId: number, bookId: number, excluded: boolean) {
    const mine = and(eq(discoverySeedExclusions.userId, userId), eq(discoverySeedExclusions.bookId, bookId));
    if (excluded) await this.db.insert(discoverySeedExclusions).values({ userId, bookId }).onConflictDoNothing();
    else await this.db.delete(discoverySeedExclusions).where(mine);
  }

  /** Newest first, and only books the reader can still open. */
  excludedSeeds(userId: number, access: BookAccessScope) {
    return this.sources(access)
      .innerJoin(discoverySeedExclusions, and(eq(discoverySeedExclusions.bookId, books.id), eq(discoverySeedExclusions.userId, userId)))
      .orderBy(desc(discoverySeedExclusions.createdAt), desc(books.id))
      .limit(500);
  }

  async mutes(userId: number): Promise<Array<DiscoveryMute & { key: string }>> {
    return this.db
      .select({ kind: discoveryMutes.kind, key: discoveryMutes.key, name: discoveryMutes.name })
      .from(discoveryMutes)
      .where(eq(discoveryMutes.userId, userId))
      .orderBy(desc(discoveryMutes.createdAt))
      .limit(2000);
  }

  async setMute(userId: number, kind: DiscoveryMuteKind, key: string, name: string, muted: boolean) {
    if (muted) {
      await this.db.insert(discoveryMutes).values({ userId, kind, key, name }).onConflictDoNothing();
    } else {
      await this.db.delete(discoveryMutes).where(and(eq(discoveryMutes.userId, userId), eq(discoveryMutes.kind, kind), eq(discoveryMutes.key, key)));
    }
  }

  /** Saving a work takes it off the Hidden list: a reader never sees it in both. */
  async setSaved(userId: number, workHash: string, work: StoredDiscoveryWork | null) {
    const mine = (table: typeof discoveryDismissals | typeof discoverySaved) => and(eq(table.userId, userId), eq(table.workHash, workHash));
    if (!work) {
      await this.db.delete(discoverySaved).where(mine(discoverySaved));
      return;
    }
    await this.db.transaction(async (tx) => {
      await tx
        .insert(discoverySaved)
        .values({ userId, workHash, work })
        .onConflictDoUpdate({ target: [discoverySaved.userId, discoverySaved.workHash], set: { work, createdAt: sql`now()` } });
      await tx.delete(discoveryDismissals).where(mine(discoveryDismissals));
    });
  }

  savedWorks(userId: number, offset: number, limit: number) {
    return this.db
      .select({ work: discoverySaved.work, createdAt: discoverySaved.createdAt })
      .from(discoverySaved)
      .where(eq(discoverySaved.userId, userId))
      .orderBy(desc(discoverySaved.createdAt), desc(discoverySaved.workHash))
      .offset(offset)
      .limit(limit);
  }

  async savedHashes(userId: number, hashes: string[]) {
    if (!hashes.length) return new Set<string>();
    const rows = await this.db
      .select({ hash: discoverySaved.workHash })
      .from(discoverySaved)
      .where(and(eq(discoverySaved.userId, userId), inArray(discoverySaved.workHash, hashes)));
    return new Set(rows.map((row) => row.hash));
  }

  async dismissedHashes(userId: number, hashes: string[]) {
    if (!hashes.length) return new Set<string>();
    const rows = await this.db
      .select({ hash: discoveryDismissals.workHash })
      .from(discoveryDismissals)
      .where(and(eq(discoveryDismissals.userId, userId), inArray(discoveryDismissals.workHash, hashes)));
    return new Set(rows.map((row) => row.hash));
  }

  /** The `ownedKey` of each candidate the reader can already open. */
  async owned(access: BookAccessScope, candidates: MetadataCandidate[]): Promise<Set<string>> {
    const owned = new Set<string>();
    if (!candidates.length || !access.libraryIds.length) return owned;
    const visible = and(openableBooks(this.db, access), eq(books.status, 'present'));
    const identifiers = (provider: MetadataProviderKey) => candidates.flatMap((item) => (item.provider === provider ? [item.providerId] : []));
    const isbns = candidates.flatMap((item) => (item.isbn13 ? [item.isbn13] : []));
    const identifiersInLibrary = async (
      column: typeof bookMetadata.audibleId | typeof bookMetadata.goodreadsId | typeof bookMetadata.isbn13 | typeof bookMetadata.isbn10,
      values: string[],
    ) => {
      if (!values.length) return new Set<string>();
      const rows = await this.db
        .selectDistinct({ value: column })
        .from(bookMetadata)
        .innerJoin(books, eq(books.id, bookMetadata.bookId))
        .where(and(visible, inArray(column, values)));
      return new Set(rows.flatMap((row) => (row.value ? [row.value] : [])));
    };
    const [asins, goodreadsIds, ownedIsbns, shortIsbns] = await Promise.all([
      identifiersInLibrary(bookMetadata.audibleId, identifiers(MetadataProviderKey.AUDIBLE)),
      identifiersInLibrary(bookMetadata.goodreadsId, identifiers(MetadataProviderKey.GOODREADS)),
      identifiersInLibrary(bookMetadata.isbn13, isbns),
      identifiersInLibrary(
        bookMetadata.isbn10,
        isbns.flatMap((isbn) => isbn10FromIsbn13(isbn) ?? []),
      ),
    ]);
    const byId = { [MetadataProviderKey.AUDIBLE]: asins, [MetadataProviderKey.GOODREADS]: goodreadsIds } as Partial<
      Record<MetadataProviderKey, Set<string>>
    >;
    const titles: string[] = [];
    for (const item of candidates) {
      const isbnOwned = item.isbn13 && (ownedIsbns.has(item.isbn13) || shortIsbns.has(isbn10FromIsbn13(item.isbn13) ?? ''));
      if (byId[item.provider]?.has(item.providerId) || isbnOwned) owned.add(ownedKey(item));
      if (item.title && !owned.has(ownedKey(item)) && isJsonbStorable(item.title)) titles.push(item.title);
    }
    if (!titles.length) return owned;

    // Each input probes the expression index. Cap common names such as "Poems" before loading credits.
    const matches = await this.db.execute<{ requested: string; title: string; subtitle: string | null; authors: string[] }>(sql`
      select wanted.title as requested, hit.title, hit.subtitle, array(
        select a.name from book_authors ba join authors a on a.id = ba.author_id
        where ba.book_id = hit.id order by ba.display_order, a.id limit 12
      ) as authors
      from jsonb_array_elements_text(${JSON.stringify([...new Set(titles)])}::jsonb) as wanted(title)
      cross join lateral (
        select ${books.id} as id, ${bookMetadata.title} as title, ${bookMetadata.subtitle} as subtitle
        from ${bookMetadata} join ${books} on ${books.id} = ${bookMetadata.bookId}
        where ${visible} and ${discoveryTitleSql(bookMetadata.title)} = ${discoveryTitleSql(sql`wanted.title`)}
        limit 64
      ) hit
    `);
    const byTitle = new Map<string, typeof matches.rows>();
    for (const row of matches.rows) {
      const group = byTitle.get(row.requested) ?? [];
      group.push(row);
      byTitle.set(row.requested, group);
    }
    for (const item of candidates) {
      if (!item.title) continue;
      const key = discoveryTitle(item.title);
      const hits = byTitle.get(item.title) ?? [];
      // A site may print as one title what the library keeps as title and subtitle ("Title: Book 2").
      const sameWork = (hit: (typeof hits)[number]) =>
        discoveryTitle(hit.title) === key || (!!hit.subtitle && discoveryTitle(hit.title + ': ' + hit.subtitle) === key);
      if (hits.some((hit) => sameWork(hit) && authorsAgree(item.authors?.[0] ?? null, hit.authors))) {
        owned.add(ownedKey(item));
      }
    }
    return owned;
  }
}

export type DiscoveryBook = NonNullable<Awaited<ReturnType<DiscoverRepository['book']>>>;

/** Sites number their books independently, so an id only means something with its provider. */
export function ownedKey(item: Pick<MetadataCandidate, 'provider' | 'providerId'>) {
  return item.provider + ':' + item.providerId;
}
