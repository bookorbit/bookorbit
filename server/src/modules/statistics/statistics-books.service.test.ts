import { BadRequestException } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

import { EMPTY_CONTENT_FILTER_RULES, type BookQuery, type GroupRule } from '@bookorbit/types';

import type { RequestUser } from '../../common/types/request-user';
import { StatisticsBooksService } from './statistics-books.service';

const dialect = new PgDialect();

function reader(): RequestUser {
  return {
    id: 5,
    username: 'reader',
    name: 'Reader',
    email: null,
    active: true,
    isSuperuser: false,
    isDefaultPassword: false,
    tokenVersion: 1,
    settings: { timezone: 'Asia/Tokyo', libraryVisibility: { hidden: { stats: [2] } } },
    avatarUrl: null,
    provisioningMethod: 'local',
    permissions: [],
    contentFilters: EMPTY_CONTENT_FILTER_RULES,
  };
}

function makeService(visible = [1, 2]) {
  const repo = { languageSpellings: vi.fn() };
  const libraryScope = { visibleIds: vi.fn().mockResolvedValue(visible) };
  const queryBuilder = { buildWhere: vi.fn().mockReturnValue(sql`listed`) };
  const bookService = {
    executeBooksQuery: vi.fn().mockResolvedValue({ items: [], total: 4, page: 0, size: 50 }),
    executeJumpBucketsQuery: vi.fn().mockResolvedValue({ buckets: [], total: 4, kind: 'letter', granularity: null }),
  };
  const service = new StatisticsBooksService(repo as never, libraryScope as never, queryBuilder as never, bookService as never);
  return { service, repo, libraryScope, queryBuilder, bookService };
}

const filter: GroupRule = { type: 'group', join: 'AND', rules: [] };
const query: BookQuery = { sort: [{ field: 'title', dir: 'asc' }], pagination: { page: 0, size: 50 }, collapseLinked: true, filter, q: 'dune' };

describe('StatisticsBooksService', () => {
  it('rejects a lens that does not parse before reading anything', async () => {
    const { service, libraryScope, bookService } = makeService();

    await expect(service.queryBooks(reader(), { lens: 'missing:rating' }, query)).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.queryJumpBuckets(reader(), { lens: '' }, { ...query, maxBuckets: 32 })).rejects.toBeInstanceOf(BadRequestException);
    expect(libraryScope.visibleIds).not.toHaveBeenCalled();
    expect(bookService.executeBooksQuery).not.toHaveBeenCalled();
  });

  it('lists the lens over the Statistics libraries with the reader’s filter, never folding editions', async () => {
    const { service, queryBuilder, bookService } = makeService();

    await expect(service.queryBooks(reader(), { lens: 'year:unknown' }, query)).resolves.toMatchObject({ total: 4 });

    expect(queryBuilder.buildWhere).toHaveBeenCalledWith(
      filter,
      expect.objectContaining({ accessibleLibraryIds: [1], userId: 5, q: 'dune', timeZone: 'Asia/Tokyo' }),
    );
    const [userId, where, sent, options] = bookService.executeBooksQuery.mock.calls[0]!;
    expect(userId).toBe(5);
    expect(dialect.sqlToQuery(where as SQL).sql).toBe('((listed and "books"."status" <> $1) and "book_metadata"."published_year" is null)');
    expect(sent).toEqual({ ...query, collapseLinked: false });
    expect(options).toEqual({ seriesSelectionFilter: filter, viewer: expect.objectContaining({ id: 5 }) });
  });

  it('counts a hidden library asked for by id and bounds gap judging to the libraries given', async () => {
    const { service, queryBuilder } = makeService();

    await service.queryBooks(reader(), { lens: 'genre:none', libraryIds: [2] }, query);

    expect(queryBuilder.buildWhere).toHaveBeenCalledWith(filter, expect.objectContaining({ accessibleLibraryIds: [2] }));
  });

  it('resolves the lens as a listing over the same books the page lists', async () => {
    const { service, bookService } = makeService();
    await service.queryBooks(reader(), { lens: 'year:unknown' }, query);

    const listing = await service.resolveListing(reader(), { lens: 'year:unknown' }, query);

    expect(listing!.sort).toBe(query.sort);
    expect(dialect.sqlToQuery(listing!.where)).toEqual(dialect.sqlToQuery(bookService.executeBooksQuery.mock.calls[0]![1] as SQL));
    await expect(service.resolveListing(reader(), { lens: 'missing:rating' }, query)).rejects.toBeInstanceOf(BadRequestException);
    await expect(makeService([]).service.resolveListing(reader(), { lens: 'year:unknown' }, query)).resolves.toBeNull();
  });

  it('answers an empty page when no Statistics library is left', async () => {
    const { service, bookService } = makeService([]);

    await expect(service.queryBooks(reader(), { lens: 'files:missing' }, query)).resolves.toEqual({ items: [], total: 0, page: 0, size: 50 });
    await expect(service.queryJumpBuckets(reader(), { lens: 'files:missing' }, { ...query, maxBuckets: 32 })).resolves.toEqual({
      buckets: [],
      total: 0,
      kind: 'letter',
      granularity: null,
    });
    expect(bookService.executeBooksQuery).not.toHaveBeenCalled();
  });

  it('resolves a language key to the spellings in scope that fold to it', async () => {
    const { service, repo, bookService } = makeService();
    repo.languageSpellings.mockResolvedValue([
      { spelling: 'en', books: 1 },
      { spelling: 'English', books: 1 },
      { spelling: 'fr', books: 1 },
    ]);

    await service.queryBooks(reader(), { lens: 'language:en' }, query);

    const where = dialect.sqlToQuery(bookService.executeBooksQuery.mock.calls[0]![1] as SQL);
    expect(where.sql).toContain('btrim("book_metadata"."language", $2) in ($3, $4)');
    expect(where.params.slice(2)).toEqual(['en', 'English']);
  });

  it('lists no language as blank values and the spellings that fold to none', async () => {
    const { service, repo, bookService } = makeService();
    repo.languageSpellings.mockResolvedValue([
      { spelling: 'en', books: 1 },
      { spelling: 'und', books: 1 },
      { spelling: 'UND-Latn', books: 1 },
    ]);

    await service.queryBooks(reader(), { lens: 'language:none' }, query);

    const where = dialect.sqlToQuery(bookService.executeBooksQuery.mock.calls[0]![1] as SQL);
    expect(where.sql).toContain(`(coalesce(btrim("book_metadata"."language", $2), '') = '' or btrim("book_metadata"."language", $3) in ($4, $5))`);
    expect(where.params.slice(3)).toEqual(['und', 'UND-Latn']);
  });

  it('runs the jump rail over the same lens in the reader’s zone', async () => {
    const { service, bookService } = makeService();

    await service.queryJumpBuckets(reader(), { lens: 'read:finished' }, { ...query, maxBuckets: 32 });

    const [userId, , sent, timeZone, options] = bookService.executeJumpBucketsQuery.mock.calls[0]!;
    expect(userId).toBe(5);
    expect(sent).toMatchObject({ collapseLinked: false, maxBuckets: 32 });
    expect(timeZone).toBe('Asia/Tokyo');
    expect(options).toEqual({ seriesSelectionFilter: filter });
  });
});
