import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

import { AuthorsRepository } from './authors.repository';

const render = (terms: SQL[]) => terms.map((term) => new PgDialect().sqlToQuery(term).sql);
const repo = new AuthorsRepository({} as never);

describe('AuthorsRepository.buildBookOrderBy title order', () => {
  it.each([
    ['library' as const, 'asc' as const, '"book_metadata"."sort_title_key" COLLATE "C" ASC NULLS LAST'],
    ['library' as const, 'desc' as const, '"book_metadata"."sort_title_key" COLLATE "C" DESC NULLS LAST'],
    ['original' as const, 'asc' as const, '"book_metadata"."title_key" COLLATE "C" ASC NULLS LAST'],
    ['original' as const, 'desc' as const, '"book_metadata"."title_key" COLLATE "C" DESC NULLS LAST'],
  ])('files a title sort under the %s key %s and ends on the id', (mode, order, expected) => {
    expect(render(repo.buildBookOrderBy('title', order, mode))).toEqual([expected, '"books"."id" asc']);
  });

  it('files a title sort under the Sort Title when the mode is unknown', () => {
    expect(render(repo.buildBookOrderBy('title', 'asc'))[0]).toBe('"book_metadata"."sort_title_key" COLLATE "C" ASC NULLS LAST');
  });

  it.each(['library', 'original'] as const)('leaves the date and year sorts as they were in %s order', (mode) => {
    expect(render(repo.buildBookOrderBy('addedAt', 'desc', mode))).toEqual(['"books"."added_at" desc', '"books"."id" asc']);
    expect(render(repo.buildBookOrderBy('publishedYear', 'asc', mode))).toEqual(['"book_metadata"."published_year" asc', '"books"."id" asc']);
  });
});
