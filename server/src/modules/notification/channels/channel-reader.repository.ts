import { Inject, Injectable } from '@nestjs/common';
import { and, eq, exists, inArray, or, sql } from 'drizzle-orm';
import { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { DEFAULT_LOCALE, isSupportedLocale, type ChannelOfferReader, type Locale, type Permission } from '@bookorbit/types';

import { hiddenLibraryIds } from '../../../common/library-visibility/library-visibility';
import { buildContentFilterClauses } from '../../../common/utils/content-filter-sql.utils';
import { DB } from '../../../db';
import * as schema from '../../../db/schema';
import {
  books,
  userContentFilterGenres,
  userContentFilterTags,
  userLibraryAccess,
  userPermissions,
  userPreferences,
  users,
} from '../../../db/schema';
import { ContentFilterRepository } from '../../user/content-filter.repository';

type Db = NodePgDatabase<typeof schema>;

/** What decides about the messages to one reader, and how they are worded. */
export interface ChannelReader extends ChannelOfferReader {
  id: number;
  permissions: Permission[];
  locale: Locale;
  /** Some books are hidden from them by what they are about. */
  restricted: boolean;
  /** Left out of their shelves, by their own choice. */
  hiddenLibraryIds: number[];
}

@Injectable()
export class ChannelReaderRepository {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly contentFilters: ContentFilterRepository,
  ) {}

  /** Those with a working account, and with `libraryId` only those who can open that library. One query for all of them. */
  async findActive(userIds: readonly number[], libraryId?: number): Promise<ChannelReader[]> {
    if (userIds.length === 0) return [];
    const canOpen = this.db
      .select({ one: sql`1` })
      .from(userLibraryAccess)
      .where(and(eq(userLibraryAccess.userId, users.id), eq(userLibraryAccess.libraryId, libraryId ?? 0)));
    const rows = await this.db
      .select({
        id: users.id,
        isSuperuser: users.isSuperuser,
        requestsHidden: sql<boolean>`coalesce(${users.settings} -> 'showBookRequests' = 'false'::jsonb, false)`,
        libraryVisibility: sql<unknown>`${users.settings} -> 'libraryVisibility'`,
        restricted: sql<boolean>`not ${users.isSuperuser} and (
          exists (select 1 from ${userContentFilterTags} where ${userContentFilterTags.userId} = ${users.id})
          or exists (select 1 from ${userContentFilterGenres} where ${userContentFilterGenres.userId} = ${users.id})
        )`,
        permissions: sql<
          Permission[]
        >`array(select ${userPermissions.permissionName}::text from ${userPermissions} where ${userPermissions.userId} = ${users.id})`,
        locale: sql<string | null>`${userPreferences.data} ->> 'locale'`,
      })
      .from(users)
      .leftJoin(userPreferences, and(eq(userPreferences.userId, users.id), eq(userPreferences.category, 'locale')))
      .where(
        and(
          inArray(users.id, [...userIds]),
          eq(users.active, true),
          libraryId === undefined ? undefined : or(eq(users.isSuperuser, true), exists(canOpen)),
        ),
      );
    return rows.map(({ requestsHidden, libraryVisibility, locale, ...reader }) => ({
      ...reader,
      hiddenLibraryIds: hiddenLibraryIds({ settings: { libraryVisibility } }, 'shelves'),
      showBookRequests: !requestsHidden,
      locale: isSupportedLocale(locale) ? locale : DEFAULT_LOCALE,
    }));
  }

  /** Which of these libraries the reader can open. */
  async findOpenLibraries({ id, isSuperuser }: Pick<ChannelReader, 'id' | 'isSuperuser'>, libraryIds: readonly number[]): Promise<Set<number>> {
    if (libraryIds.length === 0 || isSuperuser) return new Set(libraryIds);
    const rows = await this.db
      .select({ id: userLibraryAccess.libraryId })
      .from(userLibraryAccess)
      .where(and(eq(userLibraryAccess.userId, id), inArray(userLibraryAccess.libraryId, [...libraryIds])));
    return new Set(rows.map((row) => row.id));
  }

  /** Which of these books the reader can open: they are there, in a library of theirs, and no content restriction hides them. */
  async findOpenBooks({ id, isSuperuser }: Pick<ChannelReader, 'id' | 'isSuperuser'>, bookIds: readonly number[]): Promise<Set<number>> {
    if (bookIds.length === 0) return new Set();
    const canOpen = this.db
      .select({ one: sql`1` })
      .from(userLibraryAccess)
      .where(and(eq(userLibraryAccess.userId, id), eq(userLibraryAccess.libraryId, books.libraryId)));
    const mine = isSuperuser ? [] : [exists(canOpen), ...buildContentFilterClauses(await this.contentFilters.findByUserId(id), this.db)];
    const rows = await this.db
      .select({ id: books.id })
      .from(books)
      .where(and(inArray(books.id, [...bookIds]), ...mine));
    return new Set(rows.map((row) => row.id));
  }
}
