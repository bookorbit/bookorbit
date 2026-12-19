import { retainFinishedReads } from '../../db/reading-attempt-retention';
import { deleteLibraryFoldersWithHashInvalidation } from '../../db/book-file-hash-history';
import { findSortSeriesIdsForBooks, refreshSeriesSortNames } from '../../db/book-sort-title';
import { writeKoboTombstones } from '../../db/kobo-entitlement-tombstones';
import { Inject, Injectable } from '@nestjs/common';
import { and, eq, getTableColumns, gt, inArray, isNotNull, lte, or, sql } from 'drizzle-orm';
import { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { type AccessLevel, type ContentFilterRules, type LibraryStats } from '@bookorbit/types';

import { buildContentFilterClauses } from '../../common/utils/content-filter-sql.utils';
import { DB } from '../../db';
import { workCountSql } from '../../db/book-work-key';
import { MIN_VALID_FILE_TIME_MS } from '../../common/utils/file-time.utils';
import * as schema from '../../db/schema';
import { bookFiles, bookLinks, books, libraries, libraryFolders } from '../../db/schema';
import { LIBRARY_BOOK_STATUS_PRESENT } from './library.constants';

type Db = NodePgDatabase<typeof schema>;

@Injectable()
export class LibraryRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  findAll() {
    return this.db
      .select({
        ...getTableColumns(libraries),
        accessLevel: sql<AccessLevel | null>`null`,
        bookCount: sql<number>`count(${books.id})::int`,
        workCount: workCountSql,
      })
      .from(libraries)
      .leftJoin(books, and(eq(books.libraryId, libraries.id), eq(books.status, LIBRARY_BOOK_STATUS_PRESENT)))
      .leftJoin(bookLinks, eq(bookLinks.bookId, books.id))
      .groupBy(libraries.id)
      .orderBy(libraries.displayOrder, libraries.name);
  }

  findAllForUser(userId: number, contentFilters?: ContentFilterRules) {
    const filterClauses = contentFilters ? buildContentFilterClauses(contentFilters, this.db) : [];
    const bookJoinOn = and(eq(books.libraryId, libraries.id), eq(books.status, LIBRARY_BOOK_STATUS_PRESENT), ...filterClauses)!;

    return this.db
      .select({
        id: libraries.id,
        accessLevel: schema.userLibraryAccess.accessLevel,
        name: libraries.name,
        icon: libraries.icon,
        displayOrder: libraries.displayOrder,
        coverAspectRatio: libraries.coverAspectRatio,
        readOnly: libraries.readOnly,
        watch: libraries.watch,
        autoScanCronExpression: libraries.autoScanCronExpression,
        organizationMode: libraries.organizationMode,
        scanMode: libraries.scanMode,
        fileWriteEnabled: libraries.fileWriteEnabled,
        fileRenameEnabled: libraries.fileRenameEnabled,
        createdAt: libraries.createdAt,
        updatedAt: libraries.updatedAt,
        bookCount: sql<number>`count(${books.id})::int`,
        workCount: workCountSql,
      })
      .from(libraries)
      .innerJoin(schema.userLibraryAccess, and(eq(schema.userLibraryAccess.libraryId, libraries.id), eq(schema.userLibraryAccess.userId, userId)))
      .leftJoin(books, bookJoinOn)
      .leftJoin(bookLinks, eq(bookLinks.bookId, books.id))
      .groupBy(libraries.id, schema.userLibraryAccess.accessLevel)
      .orderBy(libraries.displayOrder, libraries.name);
  }

  findAutoScanSchedules() {
    return this.db
      .select({ id: libraries.id, autoScanCronExpression: libraries.autoScanCronExpression })
      .from(libraries)
      .where(isNotNull(libraries.autoScanCronExpression))
      .orderBy(libraries.id);
  }

  findById(id: number) {
    return this.db.select().from(libraries).where(eq(libraries.id, id)).limit(1);
  }

  findByIds(ids: number[]) {
    if (ids.length === 0) return Promise.resolve([]);
    return this.db.select({ id: libraries.id }).from(libraries).where(inArray(libraries.id, ids));
  }

  findByName(name: string, excludeId?: number) {
    return this.db
      .select({ id: libraries.id })
      .from(libraries)
      .where(
        excludeId
          ? and(eq(sql`lower(${libraries.name})`, name.toLowerCase()), sql`${libraries.id} != ${excludeId}`)
          : eq(sql`lower(${libraries.name})`, name.toLowerCase()),
      )
      .limit(1);
  }

  findFoldersByLibrary(libraryId: number) {
    return this.db.select().from(libraryFolders).where(eq(libraryFolders.libraryId, libraryId)).orderBy(libraryFolders.createdAt, libraryFolders.id);
  }

  findAllFolders() {
    return this.db.select().from(libraryFolders).orderBy(libraryFolders.libraryId, libraryFolders.createdAt, libraryFolders.id);
  }

  findFoldersByLibraryIds(libraryIds: number[]) {
    if (libraryIds.length === 0) return Promise.resolve([]);
    return this.db
      .select()
      .from(libraryFolders)
      .where(inArray(libraryFolders.libraryId, libraryIds))
      .orderBy(libraryFolders.libraryId, libraryFolders.createdAt, libraryFolders.id);
  }

  findAllFolderPaths() {
    return this.db
      .select({ libraryId: libraryFolders.libraryId, path: libraryFolders.path, libraryName: libraries.name, readOnly: libraries.readOnly })
      .from(libraryFolders)
      .innerJoin(libraries, eq(libraries.id, libraryFolders.libraryId))
      .orderBy(libraries.displayOrder, libraries.name, libraryFolders.createdAt, libraryFolders.id);
  }

  insert(data: typeof libraries.$inferInsert) {
    return this.db.insert(libraries).values(data).returning();
  }

  update(id: number, data: Partial<typeof libraries.$inferInsert>) {
    return this.db
      .update(libraries)
      .set({ ...data, updatedAt: new Date() })
      .where(eq(libraries.id, id))
      .returning();
  }

  insertFolders(data: (typeof libraryFolders.$inferInsert)[]) {
    return this.db.insert(libraryFolders).values(data).returning();
  }

  findBookIdsByLibrary(libraryId: number) {
    return this.db.select({ id: books.id }).from(books).where(eq(books.libraryId, libraryId));
  }

  /**
   * The library's books go with it by cascade; their finished reads stay in each reader's history.
   * A link group left with fewer than two members means "not linked", so it goes too, as it does
   * when books or folders are deleted.
   */
  delete(id: number) {
    return this.db.transaction(async (tx) => {
      const seriesIds = await findSortSeriesIdsForBooks(tx, eq(books.libraryId, id));
      await retainFinishedReads(tx, eq(books.libraryId, id));
      await writeKoboTombstones(tx, eq(books.libraryId, id));
      await tx.execute(sql`
        delete from ${schema.bookLinkGroups} g
        where g.id in (
            select l.group_id from ${schema.bookLinks} l
            join ${books} b on b.id = l.book_id
            where b.library_id = ${id}
          )
          and (
            select count(*) from ${schema.bookLinks} l
            join ${books} b on b.id = l.book_id
            where l.group_id = g.id and b.library_id <> ${id}
          ) < 2
      `);
      await tx.delete(libraries).where(eq(libraries.id, id));
      await refreshSeriesSortNames(tx, seriesIds);
    });
  }

  deleteFolder(id: number) {
    return this.db.transaction((tx) => deleteLibraryFoldersWithHashInvalidation(tx, eq(libraryFolders.id, id)));
  }

  deleteFoldersByLibrary(libraryId: number) {
    return this.db.transaction((tx) => deleteLibraryFoldersWithHashInvalidation(tx, eq(libraryFolders.libraryId, libraryId)));
  }

  async updateDisplayOrders(order: { id: number; displayOrder: number }[]) {
    await this.db.transaction(async (tx) => {
      for (const item of order) {
        await tx.update(libraries).set({ displayOrder: item.displayOrder }).where(eq(libraries.id, item.id));
      }
    });
  }

  async getStats(libraryId: number) {
    const stats = await this.getStatsForLibraries([libraryId]);
    return stats.get(libraryId)!;
  }

  async getStatsForLibraries(libraryIds: number[]) {
    const stats = new Map<number, Required<LibraryStats>>();
    for (const id of libraryIds) stats.set(id, { totalBooks: 0, totalSizeBytes: 0, formatCounts: {}, heldFormatCounts: {} });
    if (stats.size === 0) return stats;

    const presentInLibraries = and(inArray(books.libraryId, libraryIds), eq(books.status, LIBRARY_BOOK_STATUS_PRESENT));
    const [countRows, formatRows, sizeRows] = await Promise.all([
      this.db
        .select({ libraryId: books.libraryId, count: sql<number>`count(*)::int` })
        .from(books)
        .where(presentInLibraries)
        .groupBy(books.libraryId),
      this.db
        .select({
          libraryId: books.libraryId,
          format: bookFiles.format,
          primaryCount: sql<number>`count(*) filter (where ${bookFiles.id} = ${books.primaryFileId})::int`,
          heldCount: sql<number>`count(distinct ${books.id})::int`,
        })
        .from(books)
        .innerJoin(bookFiles, eq(bookFiles.bookId, books.id))
        .where(and(presentInLibraries, or(eq(bookFiles.role, 'content'), eq(bookFiles.id, books.primaryFileId))))
        .groupBy(books.libraryId, bookFiles.format),
      this.db
        .select({ libraryId: books.libraryId, totalSize: sql<number>`coalesce(sum(${bookFiles.sizeBytes}), 0)::bigint` })
        .from(bookFiles)
        .innerJoin(books, eq(books.id, bookFiles.bookId))
        .where(presentInLibraries)
        .groupBy(books.libraryId),
    ]);

    for (const row of countRows) stats.get(row.libraryId)!.totalBooks = row.count;
    for (const row of sizeRows) stats.get(row.libraryId)!.totalSizeBytes = toSafeNumber(toBigInt(row.totalSize));
    for (const row of formatRows) {
      if (!row.format) continue;
      const library = stats.get(row.libraryId)!;
      if (row.primaryCount > 0) library.formatCounts[row.format] = row.primaryCount;
      library.heldFormatCounts[row.format] = row.heldCount;
    }
    return stats;
  }

  /**
   * Which of these users can open this library, answered in one query rather than one per user.
   *
   * A superuser holds no row in the access table and reaches every library anyway, so the flag is
   * read alongside the grants: filtering on grants alone would report an administrator as having
   * access to nothing.
   */
  findUserIdsWithAccess(libraryId: number, userIds: number[]) {
    return this.db
      .select({ id: schema.users.id })
      .from(schema.users)
      .leftJoin(
        schema.userLibraryAccess,
        and(eq(schema.userLibraryAccess.userId, schema.users.id), eq(schema.userLibraryAccess.libraryId, libraryId)),
      )
      .where(and(inArray(schema.users.id, userIds), or(eq(schema.users.isSuperuser, true), isNotNull(schema.userLibraryAccess.userId))));
  }

  async getAddedAtRecomputeBounds(libraryId: number) {
    const [row] = await this.db
      .select({
        total: sql<number>`count(*)::int`,
        maxId: sql<number>`coalesce(max(${books.id}), 0)::int`,
      })
      .from(books)
      .where(eq(books.libraryId, libraryId));
    return row ?? { total: 0, maxId: 0 };
  }

  findAddedAtBookBatch(libraryId: number, afterId: number, maxId: number, limit: number) {
    return this.db
      .select({ id: books.id, addedAt: books.addedAt, previousAddedAt: sql<string>`${books.addedAt}::text` })
      .from(books)
      .where(and(eq(books.libraryId, libraryId), gt(books.id, afterId), lte(books.id, maxId)))
      .orderBy(books.id)
      .limit(limit);
  }

  findAddedAtMtimes(libraryId: number, bookIds: number[]) {
    return this.db
      .select({ bookId: bookFiles.bookId, mtime: sql<Date>`min(${bookFiles.mtime})`.mapWith(bookFiles.mtime) })
      .from(bookFiles)
      .innerJoin(books, eq(books.id, bookFiles.bookId))
      .where(
        and(
          eq(books.libraryId, libraryId),
          inArray(books.id, bookIds),
          eq(bookFiles.role, 'content'),
          gt(bookFiles.mtime, new Date(MIN_VALID_FILE_TIME_MS)),
        ),
      )
      .groupBy(bookFiles.bookId);
  }

  findAddedAtFileBatch(libraryId: number, bookIds: number[], afterId: number, limit: number) {
    return this.db
      .select({
        id: bookFiles.id,
        bookId: bookFiles.bookId,
        absolutePath: bookFiles.absolutePath,
        mtime: bookFiles.mtime,
        rootPath: libraryFolders.path,
      })
      .from(bookFiles)
      .innerJoin(books, eq(books.id, bookFiles.bookId))
      .innerJoin(libraryFolders, eq(libraryFolders.id, books.libraryFolderId))
      .where(and(eq(books.libraryId, libraryId), inArray(books.id, bookIds), eq(bookFiles.role, 'content'), gt(bookFiles.id, afterId)))
      .orderBy(bookFiles.id)
      .limit(limit);
  }

  async updateAddedAtBatch(libraryId: number, values: { id: number; addedAt: Date; previousAddedAt: string }[]): Promise<number[]> {
    if (values.length === 0) return [];
    const rows = sql.join(
      values.map(({ id, addedAt, previousAddedAt }) => sql`(${id}::int, ${addedAt.toISOString()}::timestamptz, ${previousAddedAt}::timestamptz)`),
      sql`, `,
    );
    const result = await this.db
      .update(books)
      .set({ addedAt: sql`dates.added_at`, updatedAt: new Date() })
      .from(sql`(values ${rows}) as dates(id, added_at, previous_added_at)`)
      .where(and(eq(books.libraryId, libraryId), sql`${books.id} = dates.id`, sql`${books.addedAt} = dates.previous_added_at`))
      .returning({ id: books.id });
    return result.map(({ id }) => id);
  }

  getAccess(libraryId: number) {
    return this.db.query.userLibraryAccess.findMany({
      where: eq(schema.userLibraryAccess.libraryId, libraryId),
    });
  }

  async grantAccess(libraryId: number, userId: number, accessLevel: AccessLevel) {
    await this.db
      .insert(schema.userLibraryAccess)
      .values({ libraryId, userId, accessLevel })
      .onConflictDoUpdate({
        target: [schema.userLibraryAccess.libraryId, schema.userLibraryAccess.userId],
        set: { accessLevel },
      });
  }

  async updateAccess(libraryId: number, userId: number, accessLevel: AccessLevel) {
    await this.db
      .update(schema.userLibraryAccess)
      .set({ accessLevel })
      .where(and(eq(schema.userLibraryAccess.libraryId, libraryId), eq(schema.userLibraryAccess.userId, userId)));
  }

  async revokeAccess(libraryId: number, userId: number) {
    await this.db
      .delete(schema.userLibraryAccess)
      .where(and(eq(schema.userLibraryAccess.libraryId, libraryId), eq(schema.userLibraryAccess.userId, userId)));
  }

  getUsersNotInLibrary(libraryId: number) {
    const subquery = this.db
      .select({ userId: schema.userLibraryAccess.userId })
      .from(schema.userLibraryAccess)
      .where(eq(schema.userLibraryAccess.libraryId, libraryId));

    return this.db
      .select({ id: schema.users.id, username: schema.users.username, name: schema.users.name })
      .from(schema.users)
      .where(and(eq(schema.users.active, true), sql`${schema.users.id} not in (${subquery})`));
  }

  getAccessWithUsers(libraryId: number) {
    return this.db
      .select({
        userId: schema.userLibraryAccess.userId,
        accessLevel: schema.userLibraryAccess.accessLevel,
        username: schema.users.username,
        name: schema.users.name,
      })
      .from(schema.userLibraryAccess)
      .innerJoin(schema.users, eq(schema.users.id, schema.userLibraryAccess.userId))
      .where(eq(schema.userLibraryAccess.libraryId, libraryId));
  }
}

function toBigInt(value: unknown): bigint {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number') return BigInt(value);
  if (typeof value === 'string') return BigInt(value);
  throw new TypeError(`Unsupported bigint value: ${String(value)}`);
}

function toSafeNumber(value: bigint): number {
  const maxSafe = BigInt(Number.MAX_SAFE_INTEGER);
  if (value > maxSafe) {
    throw new RangeError('Library stats totalSizeBytes exceeds Number.MAX_SAFE_INTEGER');
  }
  return Number(value);
}
