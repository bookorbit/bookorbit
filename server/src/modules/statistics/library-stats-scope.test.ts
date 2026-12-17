import { sql } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

import { EMPTY_CONTENT_FILTER_RULES } from '@bookorbit/types';

import type { RequestUser } from '../../common/types/request-user';
import { resolveStatisticsLibraryIds, statisticsBooksWhere, statisticsContentFilters, statisticsTimeZone } from './library-stats-scope';

const dialect = new PgDialect();

function reader(overrides: Partial<RequestUser> = {}): RequestUser {
  return {
    id: 5,
    username: 'reader',
    name: 'Reader',
    email: null,
    active: true,
    isSuperuser: false,
    isDefaultPassword: false,
    tokenVersion: 1,
    settings: { timezone: 'Europe/Berlin', libraryVisibility: { hidden: { stats: [3] } } },
    avatarUrl: null,
    provisioningMethod: 'local',
    permissions: [],
    contentFilters: { ...EMPTY_CONTENT_FILTER_RULES, excludeTagIds: [9] },
    ...overrides,
  };
}

describe('resolveStatisticsLibraryIds', () => {
  const libraryScope = { visibleIds: vi.fn().mockResolvedValue([4, 3, 1]) };

  it('leaves out libraries hidden from Statistics when none are asked for', async () => {
    await expect(resolveStatisticsLibraryIds(libraryScope, reader())).resolves.toEqual([1, 4]);
    await expect(resolveStatisticsLibraryIds(libraryScope, reader(), [])).resolves.toEqual([1, 4]);
  });

  it('counts a hidden library asked for by id, and never one the reader cannot see', async () => {
    await expect(resolveStatisticsLibraryIds(libraryScope, reader(), [3, 99, 3])).resolves.toEqual([3]);
    await expect(resolveStatisticsLibraryIds(libraryScope, reader(), [99])).resolves.toEqual([]);
  });

  it('ignores visibility settings that are not a list of ids', async () => {
    const user = reader({ settings: { libraryVisibility: { hidden: { stats: 'all' } } } });
    await expect(resolveStatisticsLibraryIds(libraryScope, user)).resolves.toEqual([1, 3, 4]);
  });
});

describe('statisticsBooksWhere', () => {
  it('scopes through the shared query builder and leaves out books still being processed', () => {
    const queryBuilder = { buildWhere: vi.fn().mockReturnValue(sql`scoped`) };
    const user = reader();

    const where = statisticsBooksWhere(queryBuilder, user, [1, 4], { q: 'dune' });

    expect(queryBuilder.buildWhere).toHaveBeenCalledWith(undefined, {
      accessibleLibraryIds: [1, 4],
      userId: 5,
      canFilterOtherRequesters: false,
      q: 'dune',
      timeZone: 'Europe/Berlin',
      contentFilters: user.contentFilters,
    });
    expect(dialect.sqlToQuery(where)).toMatchObject({ sql: '(scoped and "books"."status" <> $1)', params: ['processing'] });
  });

  it('applies no content filters to a superuser and falls back to UTC for a bad zone', () => {
    const admin = reader({ isSuperuser: true, settings: { timezone: 'Not/AZone' } });
    expect(statisticsContentFilters(admin)).toBeUndefined();
    expect(statisticsTimeZone(admin)).toBe('UTC');
  });
});
