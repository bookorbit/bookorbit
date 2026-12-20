import { randomUUID } from 'crypto';

import { eq } from 'drizzle-orm';

import type { BooksPage, GroupRule, Rule, RuleField, RuleOperator, SmartScope } from '@bookorbit/types';

import * as schema from '../src/db/schema';
import {
  authHeader,
  closeAuthorizationMatrixE2EContext,
  createAuthorizationMatrixE2EContext,
  createLibraryWithFolder,
  createUserAndLogin,
  grantLibraryAccess,
  type AuthorizationMatrixE2EContext,
  type CreatedLibrary,
  type TestUserSession,
} from './e2e/authorization-matrix/authorization-matrix-harness';

const SCENARIO_TIMEOUT_MS = 60_000;

interface SeededBook {
  title: string;
  pageCount: number | null;
  publishedYear: number | null;
  metadataScore: number | null;
  sizeBytes: number;
  rating: number | null;
  ratingCount: number | null;
}

const SEEDED: SeededBook[] = [
  { title: 'Hundred', pageCount: 100, publishedYear: 2000, metadataScore: 50, sizeBytes: 1000, rating: 3, ratingCount: 10 },
  { title: 'Hundred and one', pageCount: 101, publishedYear: 2001, metadataScore: 51, sizeBytes: 2000, rating: 4, ratingCount: 11 },
  { title: 'Long', pageCount: 250, publishedYear: 2010, metadataScore: 90, sizeBytes: 3000, rating: null, ratingCount: null },
  { title: 'Unknown', pageCount: null, publishedYear: null, metadataScore: null, sizeBytes: 4000, rating: null, ratingCount: null },
];

function rule(field: RuleField, operator: RuleOperator, value?: number, valueTo?: number): Rule {
  return { type: 'rule', field, operator, value, valueTo };
}

function group(...rules: Rule[]): GroupRule {
  return { type: 'group', join: 'AND', rules };
}

/**
 * Rules on whole-number fields (page count, years, metadata score, file size, community rating
 * count, the reader's own stars) take any finite number. A fraction or a number past the column's
 * range must compare as a number, never fail the query: one such rule in a saved scope used to
 * fail the reader's whole scope list.
 */
describe('Numeric rule values on whole-number fields (e2e)', { timeout: SCENARIO_TIMEOUT_MS }, () => {
  let ctx!: AuthorizationMatrixE2EContext;
  let shelf!: CreatedLibrary;
  let reader!: TestUserSession;
  const ids = new Map<string, number>();
  let inoSequence = 960_000;

  async function seedBook(book: SeededBook): Promise<void> {
    const slug = `${book.title.toLowerCase().replaceAll(' ', '-')}-${randomUUID()}`;
    const [row] = await ctx.db
      .insert(schema.books)
      .values({
        libraryId: shelf.libraryId,
        libraryFolderId: shelf.libraryFolderId,
        folderPath: `${shelf.folderPath}/${slug}`,
        status: 'present',
      })
      .returning({ id: schema.books.id });
    const bookId = row!.id;

    await ctx.db.insert(schema.bookMetadata).values({
      bookId,
      title: book.title,
      pageCount: book.pageCount,
      publishedYear: book.publishedYear,
      metadataScore: book.metadataScore,
    });
    inoSequence += 1;
    const [file] = await ctx.db
      .insert(schema.bookFiles)
      .values({
        bookId,
        libraryFolderId: shelf.libraryFolderId,
        absolutePath: `${shelf.folderPath}/${slug}/${slug}.epub`,
        relPath: `${slug}/${slug}.epub`,
        ino: BigInt(inoSequence),
        sizeBytes: book.sizeBytes,
        format: 'epub',
        role: 'content',
      })
      .returning({ id: schema.bookFiles.id });
    await ctx.db.update(schema.books).set({ primaryFileId: file!.id }).where(eq(schema.books.id, bookId));
    if (book.rating !== null) await ctx.db.insert(schema.userBookRatings).values({ userId: reader.userId, bookId, rating: book.rating });
    if (book.ratingCount !== null) {
      await ctx.db.insert(schema.bookCommunityRatings).values({ bookId, provider: 'goodreads', rating: 4, ratingCount: book.ratingCount });
    }
    ids.set(book.title, bookId);
  }

  function booksTitled(...titles: string[]): number[] {
    return titles.map((title) => ids.get(title)!).sort((a, b) => a - b);
  }

  async function inject(method: 'GET' | 'POST', url: string, payload?: Record<string, unknown>) {
    return ctx.app.inject({ method, url: `/api/v1${url}`, headers: authHeader(reader.accessToken), payload });
  }

  async function matchedBookIds(filter: GroupRule): Promise<number[]> {
    const response = await inject('POST', '/books/query', { filter, pagination: { page: 0, size: 100 } });
    expect(response.statusCode, response.body).toBe(201);
    return (response.json() as BooksPage).items.map((item) => item.id).sort((a, b) => a - b);
  }

  beforeAll(async () => {
    ctx = await createAuthorizationMatrixE2EContext();
    shelf = await createLibraryWithFolder(ctx, { name: `numeric-rules-${randomUUID()}` });
    reader = await createUserAndLogin(ctx);
    await grantLibraryAccess(ctx, reader.userId, shelf.libraryId);
    for (const book of SEEDED) await seedBook(book);
  });

  afterAll(async () => {
    await closeAuthorizationMatrixE2EContext(ctx);
  });

  it('compares a fractional page count as a number', async () => {
    expect(await matchedBookIds(group(rule('pageCount', 'gte', 100.5)))).toEqual(booksTitled('Hundred and one', 'Long'));
    expect(await matchedBookIds(group(rule('pageCount', 'gt', 100.5)))).toEqual(booksTitled('Hundred and one', 'Long'));
    expect(await matchedBookIds(group(rule('pageCount', 'lt', 100.5)))).toEqual(booksTitled('Hundred'));
    expect(await matchedBookIds(group(rule('pageCount', 'lte', 100.5)))).toEqual(booksTitled('Hundred'));
    expect(await matchedBookIds(group(rule('pageCount', 'between', 99.5, 101.5)))).toEqual(booksTitled('Hundred', 'Hundred and one'));
  });

  it('compares a page count past the column range as a number', async () => {
    expect(await matchedBookIds(group(rule('pageCount', 'gte', 3_000_000_000)))).toEqual([]);
    expect(await matchedBookIds(group(rule('pageCount', 'lt', 3_000_000_000)))).toEqual(booksTitled('Hundred', 'Hundred and one', 'Long'));
  });

  it('compares fractional years, metadata scores and file sizes as numbers', async () => {
    expect(await matchedBookIds(group(rule('publishedYear', 'between', 2000.5, 2010.5)))).toEqual(booksTitled('Hundred and one', 'Long'));
    expect(await matchedBookIds(group(rule('publishedYear', 'eq', 2000.5)))).toEqual([]);
    expect(await matchedBookIds(group(rule('originalPublishedYear', 'gte', 1999.5)))).toEqual([]);
    expect(await matchedBookIds(group(rule('metadataScore', 'gte', 50.5)))).toEqual(booksTitled('Hundred and one', 'Long'));
    expect(await matchedBookIds(group(rule('fileSize', 'gte', 1500.5)))).toEqual(booksTitled('Hundred and one', 'Long', 'Unknown'));
    expect(await matchedBookIds(group(rule('fileSize', 'lt', 1e20)))).toEqual(booksTitled('Hundred', 'Hundred and one', 'Long', 'Unknown'));
  });

  it("compares a fractional community rating count and the reader's own stars as numbers", async () => {
    expect(await matchedBookIds(group(rule('communityRatingCount', 'gte', 10.5)))).toEqual(booksTitled('Hundred and one'));
    expect(await matchedBookIds(group(rule('communityRatingCount', 'notEq', 10.5)))).toEqual(booksTitled('Hundred', 'Hundred and one'));
    expect(await matchedBookIds(group(rule('rating', 'gte', 3.5)))).toEqual(booksTitled('Hundred and one'));
    expect(await matchedBookIds(group(rule('rating', 'eq', 3.5)))).toEqual([]);
  });

  it('keeps whole-number values comparing as before', async () => {
    expect(await matchedBookIds(group(rule('pageCount', 'gte', 101)))).toEqual(booksTitled('Hundred and one', 'Long'));
    expect(await matchedBookIds(group(rule('rating', 'eq', 3)))).toEqual(booksTitled('Hundred'));
    expect(await matchedBookIds(group(rule('communityRating', 'gte', 4)))).toEqual(booksTitled('Hundred', 'Hundred and one'));
  });

  it('saves, lists and runs a smart scope with a fractional page count', async () => {
    const filter = group(rule('pageCount', 'gte', 100.5));
    const created = await inject('POST', '/smart-scopes', { name: `Longer than a hundred ${randomUUID()}`, icon: 'library', filter });
    expect(created.statusCode, created.body).toBe(201);
    const scope = created.json() as SmartScope;
    expect(scope.bookCount).toBe(2);

    const listed = await inject('GET', '/smart-scopes');
    expect(listed.statusCode, listed.body).toBe(200);
    expect((listed.json() as SmartScope[]).find((item) => item.id === scope.id)?.bookCount).toBe(2);

    const page = await inject('POST', `/smart-scopes/${scope.id}/books/query`, { pagination: { page: 0, size: 100 } });
    expect(page.statusCode, page.body).toBe(201);
    expect((page.json() as BooksPage).items.map((item) => item.id).sort((a, b) => a - b)).toEqual(booksTitled('Hundred and one', 'Long'));
  });
});
