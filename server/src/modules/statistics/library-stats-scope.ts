import { and, ne, type SQL } from 'drizzle-orm';

import { Permission, type ContentFilterRules, type GroupRule } from '@bookorbit/types';

import type { LibraryScopeService } from '../../common/library-scope/library-scope.service';
import { withoutHiddenLibraries } from '../../common/library-visibility/library-visibility';
import type { RequestUser } from '../../common/types/request-user';
import { resolveTimeZone } from '../../common/utils/timezone.utils';
import { books } from '../../db/schema';
import type { BookQueryBuilder } from '../book/book-query-builder.service';

/**
 * The libraries a Library Stats answer covers, ascending. Asked for none, every library the reader
 * can see except those hidden from Statistics; asked for some, those the reader can see, hidden or
 * not. The cards and the lens lists both resolve their libraries here, so a link carries the set
 * its card counted.
 */
export async function resolveStatisticsLibraryIds(
  libraryScope: Pick<LibraryScopeService, 'visibleIds'>,
  user: RequestUser,
  requested?: readonly number[],
): Promise<number[]> {
  const visible = await libraryScope.visibleIds(user);
  const wanted = requested?.length ? new Set(requested) : null;
  const ids = wanted ? visible.filter((id) => wanted.has(id)) : withoutHiddenLibraries(visible, user, 'stats');
  return [...new Set(ids)].sort((a, b) => a - b);
}

export function statisticsTimeZone(user: RequestUser): string {
  return resolveTimeZone((user.settings as { timezone?: unknown } | undefined)?.timezone, 'UTC');
}

export function statisticsContentFilters(user: RequestUser): ContentFilterRules | undefined {
  return user.isSuperuser ? undefined : user.contentFilters;
}

/**
 * The books of these libraries the reader may see, as the book list scopes them: the shared query
 * builder's library and content-filter clauses plus the list's own rule that books still being
 * processed are not shown. `filter` and `q` narrow it further, as a list's toolbar does.
 */
export function statisticsBooksWhere(
  queryBuilder: Pick<BookQueryBuilder, 'buildWhere'>,
  user: RequestUser,
  libraryIds: number[],
  narrowing: { filter?: GroupRule; q?: string } = {},
): SQL {
  const where = queryBuilder.buildWhere(narrowing.filter, {
    accessibleLibraryIds: libraryIds,
    userId: user.id,
    canFilterOtherRequesters: user.isSuperuser || user.permissions.includes(Permission.ManageAppSettings),
    q: narrowing.q,
    timeZone: statisticsTimeZone(user),
    contentFilters: statisticsContentFilters(user),
  });
  return and(where, ne(books.status, 'processing'))!;
}
