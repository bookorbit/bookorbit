import { realignAudioTrackOrder } from '../../db/audio-track-order';
import {
  bumpKoreaderHashRevisions,
  recordBookFileHashHistory,
  deleteBookFilesWithHashInvalidation,
  deleteBooksWithHashInvalidation,
} from '../../db/book-file-hash-history';
import { Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, gt, gte, inArray, isNotNull, isNull, lt, lte, ne, or, sql, type SQL } from 'drizzle-orm';
import type { JobView } from '@bookorbit/types';
import { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { DB } from '../../db';
import * as schema from '../../db/schema';
import {
  audiobookProgress,
  authors,
  bookAuthors,
  bookFiles,
  bookmarks,
  bookGenres,
  bookMetadata,
  books,
  genres,
  koreaderDeviceProgress,
  libraries,
  libraryFolders,
  scanJobs,
  userLibraryAccess,
  users,
} from '../../db/schema';
import { chunk } from '../../common/utils/batch.utils';
import { rankFileRowsByBook } from '../../common/utils/primary-file-selection.utils';
import { afterPosition, keysetOrder, microseconds, type JobKey, type JobPosition, type KeysetColumns } from '../jobs/job-keyset';
import type { LibraryRoot } from './lib/library-roots';

type Db = NodePgDatabase<typeof schema>;
type DbTransaction = Parameters<Parameters<Db['transaction']>[0]>[0];
type MoveBookToLibraryResult = Pick<typeof books.$inferSelect, 'id' | 'libraryId' | 'libraryFolderId' | 'folderPath' | 'status' | 'primaryFileId'> & {
  previousLibraryId: number;
  libraryChanged: boolean;
};

const CLAIM_LOOKUP_BATCH_SIZE = 1000;
const LIBRARY_LOOKUP_CHUNK = 1000;

/** When a finished scan ended, never null, so no row drops out of a keyset comparison. */
const SCAN_FINISH = sql`coalesce(${scanJobs.completedAt}, ${scanJobs.startedAt})`;

/**
 * Finished scans History may list: automatic scans that changed nothing are left out. Written with
 * literals so the planner can match it to the partial index that carries the same predicate.
 */
const SCAN_LISTED = sql`(${scanJobs.status} in ('completed', 'failed') and not (${scanJobs.status} = 'completed' and ${scanJobs.triggeredBy} <> 'manual' and ${scanJobs.addedCount} = 0 and ${scanJobs.updatedCount} = 0 and ${scanJobs.missingCount} = 0))`;

export interface ScanJobPageQuery {
  view: JobView;
  /** Libraries the viewer can access; null for every library. */
  libraryIds: readonly number[] | null;
  /** Failed scans that finished at or before this have aged into History. */
  cutoffAt: Date;
  after: JobPosition | null;
  typeIndex: number;
  limit: number;
}

export interface ScanJobPageRow {
  id: number;
  libraryId: number;
  status: string;
  triggeredBy: string;
  startedAt: Date;
  completedAt: Date | null;
  key: JobKey;
}

export interface ScanJobCounts {
  running: number;
  failed: number;
}

const SCAN_PAGE_COLUMNS = {
  id: scanJobs.id,
  libraryId: scanJobs.libraryId,
  status: scanJobs.status,
  triggeredBy: scanJobs.triggeredBy,
  startedAt: scanJobs.startedAt,
  completedAt: scanJobs.completedAt,
};

@Injectable()
export class ScannerRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  // ── Scan Jobs ──────────────────────────────────────────────────────────────

  async createScanJob(libraryId: number, triggeredBy: string) {
    const [job] = await this.db.insert(scanJobs).values({ libraryId, triggeredBy }).returning();
    return job;
  }

  async completeScanJob(id: number, counts: { addedCount: number; updatedCount: number; missingCount: number }) {
    await this.db
      .update(scanJobs)
      .set({ ...counts, status: 'completed', completedAt: new Date() })
      .where(eq(scanJobs.id, id));
  }

  async failScanJob(id: number, errorMessage: string) {
    await this.db.update(scanJobs).set({ status: 'failed', errorMessage, completedAt: new Date() }).where(eq(scanJobs.id, id));
  }

  async failAllRunningJobs(errorMessage: string): Promise<void> {
    await this.db.update(scanJobs).set({ status: 'failed', errorMessage, completedAt: new Date() }).where(eq(scanJobs.status, 'running'));
  }

  /** Newest scan jobs for one library, for the history panel. */
  async findRecentScanJobs(libraryId: number, limit: number) {
    return this.db
      .select({
        id: scanJobs.id,
        status: scanJobs.status,
        triggeredBy: scanJobs.triggeredBy,
        startedAt: scanJobs.startedAt,
        completedAt: scanJobs.completedAt,
        addedCount: scanJobs.addedCount,
        updatedCount: scanJobs.updatedCount,
        missingCount: scanJobs.missingCount,
        errorMessage: scanJobs.errorMessage,
      })
      .from(scanJobs)
      .where(eq(scanJobs.libraryId, libraryId))
      .orderBy(desc(scanJobs.startedAt))
      .limit(limit);
  }

  /** Most recent scan job per library, in one round trip. Libraries never scanned are simply absent. */
  async findLatestScanJobs(libraryIds: number[]) {
    if (libraryIds.length === 0) return [];
    return this.db
      .selectDistinctOn([scanJobs.libraryId], {
        libraryId: scanJobs.libraryId,
        status: scanJobs.status,
        triggeredBy: scanJobs.triggeredBy,
        startedAt: scanJobs.startedAt,
        completedAt: scanJobs.completedAt,
        addedCount: scanJobs.addedCount,
        updatedCount: scanJobs.updatedCount,
        missingCount: scanJobs.missingCount,
        errorMessage: scanJobs.errorMessage,
      })
      .from(scanJobs)
      .where(inArray(scanJobs.libraryId, libraryIds))
      .orderBy(scanJobs.libraryId, desc(scanJobs.startedAt));
  }

  /**
   * A page of scans for the Jobs area, in the view's keyset order. Scans never queue or wait on a
   * person: the Queue holds running scans only and Needs you is empty.
   */
  async pageForJobs(query: ScanJobPageQuery): Promise<ScanJobPageRow[]> {
    if (query.view === 'needs-you' || query.libraryIds?.length === 0) return [];
    return query.view === 'queue' ? await this.runningPage(query) : await this.settledPage(query);
  }

  /** Running scans and failed scans still inside the Failed window, in the libraries given. */
  async countForJobs(libraryIds: readonly number[] | null, cutoffAt: Date): Promise<ScanJobCounts> {
    if (libraryIds?.length === 0) return { running: 0, failed: 0 };
    const failed = this.failedShown(cutoffAt);
    const [row] = await this.db
      .select({
        running: sql<number>`count(*) filter (where ${scanJobs.status} = 'running')`.mapWith(Number),
        failed: sql<number>`count(*) filter (where ${failed})`.mapWith(Number),
      })
      .from(scanJobs)
      .where(and(or(eq(scanJobs.status, 'running'), failed), this.inLibraries(libraryIds)));
    return { running: row?.running ?? 0, failed: row?.failed ?? 0 };
  }

  /** The scans with these ids, for answering an action on them. */
  async findScanJobsByIds(ids: readonly number[]): Promise<Pick<ScanJobPageRow, 'id' | 'libraryId' | 'status'>[]> {
    if (ids.length === 0) return [];
    return await this.db
      .select({ id: scanJobs.id, libraryId: scanJobs.libraryId, status: scanJobs.status })
      .from(scanJobs)
      .where(inArray(scanJobs.id, [...ids]));
  }

  /** Library names for the scans a page of jobs is about. */
  async findLibraryNames(libraryIds: readonly number[]): Promise<Map<number, string>> {
    if (libraryIds.length === 0) return new Map();
    const rows = await this.db
      .select({ id: libraries.id, name: libraries.name })
      .from(libraries)
      .where(inArray(libraries.id, [...libraryIds]));
    return new Map(rows.map((row) => [row.id, row.name]));
  }

  /**
   * Deletes up to `limit` finished scans that ended before `before`. Each library keeps its newest
   * scan and its newest completed scan, which the library overview, the "Scanned X ago" header and
   * the "never scanned" check read. Returns how many went.
   */
  async deleteFinishedScanJobsBefore(before: Date, limit: number): Promise<number> {
    const result = await this.db.execute(sql`
      delete from ${scanJobs}
      where id in (
        select s.id from ${scanJobs} s
        where s.status in ('completed', 'failed')
          and coalesce(s.completed_at, s.started_at) < ${before}
          and s.id <> (select k.id from ${scanJobs} k where k.library_id = s.library_id order by k.started_at desc, k.id desc limit 1)
          and s.id is distinct from (
            select k.id from ${scanJobs} k where k.library_id = s.library_id and k.status = 'completed' order by k.started_at desc, k.id desc limit 1
          )
        order by s.id
        limit ${limit}
      )`);
    return result.rowCount ?? 0;
  }

  /** Running scans, oldest first. Several can run at once, one per library. */
  private async runningPage(query: ScanJobPageQuery): Promise<ScanJobPageRow[]> {
    const at = microseconds(sql`${scanJobs.startedAt}`);
    // Every running scan sits in the first band at rank 0. Cast, since a bare 0 in ORDER BY names a column position.
    const band = sql`0::integer`;
    const columns: KeysetColumns = {
      prefix: [
        { kind: 'number', expr: band },
        { kind: 'number', expr: band },
      ],
      suffix: [{ kind: 'number', expr: at }],
      id: { kind: 'number', expr: sql`${scanJobs.id}` },
    };
    const rows = await this.db
      .select({ ...SCAN_PAGE_COLUMNS, at })
      .from(scanJobs)
      .where(
        and(
          eq(scanJobs.status, 'running'),
          this.inLibraries(query.libraryIds),
          query.after ? afterPosition(columns, 'queue', query.after, query.typeIndex) : undefined,
        ),
      )
      .orderBy(...keysetOrder(columns, 'queue'))
      .limit(query.limit);
    return rows.map(({ at: since, ...row }) => ({ ...row, key: { prefix: [0, 0], suffix: [since], id: row.id } }));
  }

  /** Failed and History by when the scan finished, newest first. */
  private async settledPage(query: ScanJobPageQuery): Promise<ScanJobPageRow[]> {
    const columns: KeysetColumns = { prefix: [{ kind: 'time', expr: SCAN_FINISH }], suffix: [], id: { kind: 'number', expr: sql`${scanJobs.id}` } };
    const rows = await this.db
      .select({ ...SCAN_PAGE_COLUMNS, finish: microseconds(SCAN_FINISH) })
      .from(scanJobs)
      .where(
        and(
          query.view === 'failed' ? this.failedShown(query.cutoffAt) : this.historyShown(query.cutoffAt),
          this.inLibraries(query.libraryIds),
          query.after ? afterPosition(columns, query.view, query.after, query.typeIndex) : undefined,
        ),
      )
      .orderBy(...keysetOrder(columns, query.view))
      .limit(query.limit);
    return rows.map(({ finish, ...row }) => ({ ...row, key: { prefix: [finish], suffix: [], id: row.id } }));
  }

  /** Failed and finished after the cutoff: what the Failed view still shows. */
  private failedShown(cutoffAt: Date): SQL {
    return and(SCAN_LISTED, eq(scanJobs.status, 'failed'), sql`${SCAN_FINISH} > ${cutoffAt}`)!;
  }

  /** Completed scans worth listing, and failed ones that have aged out of Failed. */
  private historyShown(cutoffAt: Date): SQL {
    return and(SCAN_LISTED, or(ne(scanJobs.status, 'failed'), sql`${SCAN_FINISH} <= ${cutoffAt}`))!;
  }

  private inLibraries(libraryIds: readonly number[] | null): SQL | undefined {
    return libraryIds === null ? undefined : inArray(scanJobs.libraryId, [...libraryIds]);
  }

  // ── Library Folders ────────────────────────────────────────────────────────

  async findLibraryFolders(libraryId: number) {
    return this.db.select().from(libraryFolders).where(eq(libraryFolders.libraryId, libraryId));
  }

  /** Every library's folders, which decide who owns a path when folders overlap. */
  async findAllLibraryRoots(): Promise<LibraryRoot[]> {
    return this.db.select({ id: libraryFolders.id, libraryId: libraryFolders.libraryId, path: libraryFolders.path }).from(libraryFolders);
  }

  /**
   * Books filed under one of `fromFolderIds` at one of these folder paths, which now belong to a
   * folder of `libraryId`. One that library already has a book at is left where it is: moving it
   * would collide with that book.
   */
  async findBooksToClaim(
    fromFolderIds: readonly number[],
    libraryId: number,
    folderPaths: readonly string[],
  ): Promise<Array<{ id: number; libraryId: number; folderPath: string }>> {
    if (fromFolderIds.length === 0 || folderPaths.length === 0) return [];
    const found: Array<{ id: number; libraryId: number; folderPath: string }> = [];
    for (let index = 0; index < folderPaths.length; index += CLAIM_LOOKUP_BATCH_SIZE) {
      const batch = folderPaths.slice(index, index + CLAIM_LOOKUP_BATCH_SIZE);
      const rows = await this.db
        .select({ id: books.id, libraryId: books.libraryId, folderPath: books.folderPath })
        .from(books)
        .where(
          and(
            inArray(books.libraryFolderId, [...fromFolderIds]),
            inArray(books.folderPath, batch),
            sql`not exists (select 1 from ${books} mine where mine.library_id = ${libraryId} and mine.folder_path = ${books.folderPath} and mine.id <> ${books.id})`,
          ),
        );
      found.push(...rows);
    }
    return found;
  }

  async findLibrarySettings(libraryId: number) {
    const [row] = await this.db
      .select({
        allowedFormats: libraries.allowedFormats,
        formatPriority: libraries.formatPriority,
        metadataPrecedence: libraries.metadataPrecedence,
        regexMetadata: libraries.regexMetadata,
        excludePatterns: libraries.excludePatterns,
        organizationMode: libraries.organizationMode,
        addedAtSource: libraries.addedAtSource,
      })
      .from(libraries)
      .where(eq(libraries.id, libraryId));
    return row ?? null;
  }

  async findLibraryFolderPath(libraryFolderId: number): Promise<string | null> {
    const [row] = await this.db.select({ path: libraryFolders.path }).from(libraryFolders).where(eq(libraryFolders.id, libraryFolderId)).limit(1);
    return row?.path ?? null;
  }

  async findLibraryName(libraryId: number): Promise<string | null> {
    const [row] = await this.db.select({ name: libraries.name }).from(libraries).where(eq(libraries.id, libraryId)).limit(1);
    return row?.name ?? null;
  }

  async findLibraryAccessibleUserIds(libraryId: number): Promise<number[]> {
    const [accessRows, superuserRows] = await Promise.all([
      this.db.select({ userId: userLibraryAccess.userId }).from(userLibraryAccess).where(eq(userLibraryAccess.libraryId, libraryId)),
      this.db.select({ userId: users.id }).from(users).where(eq(users.isSuperuser, true)),
    ]);

    const userIds = new Set<number>();
    for (const row of accessRows) userIds.add(row.userId);
    for (const row of superuserRows) userIds.add(row.userId);
    return [...userIds];
  }

  // ── Books ──────────────────────────────────────────────────────────────────

  async findBooksByLibraryFolder(libraryFolderId: number) {
    return this.db
      .select({
        id: books.id,
        status: books.status,
        folderPath: books.folderPath,
        primaryFileId: books.primaryFileId,
      })
      .from(books)
      .where(eq(books.libraryFolderId, libraryFolderId));
  }

  /** Books filed under a library folder but located at `folderPath`, with their content files. */
  async findBooksAtFolderPath(libraryFolderId: number, folderPath: string) {
    const rows = await this.db
      .select({ id: books.id, libraryId: books.libraryId, primaryFileId: books.primaryFileId })
      .from(books)
      .where(and(eq(books.libraryFolderId, libraryFolderId), eq(books.folderPath, folderPath)));
    if (rows.length === 0) return [];
    const files = await this.db
      .select({ id: bookFiles.id, bookId: bookFiles.bookId, absolutePath: bookFiles.absolutePath })
      .from(bookFiles)
      .where(
        and(
          inArray(
            bookFiles.bookId,
            rows.map((row) => row.id),
          ),
          eq(bookFiles.role, 'content'),
        ),
      )
      .orderBy(asc(bookFiles.sortOrder), asc(bookFiles.id));
    return rows.map((row) => ({ ...row, contentFiles: files.filter((file) => file.bookId === row.id) }));
  }

  async bookExistsAtFolderPath(libraryId: number, folderPath: string): Promise<boolean> {
    const [row] = await this.db
      .select({ id: books.id })
      .from(books)
      .where(and(eq(books.libraryId, libraryId), eq(books.folderPath, folderPath)))
      .limit(1);
    return !!row;
  }

  async findPrimaryBookFilesByLibrary(libraryId: number) {
    return this.db
      .select({ bookId: books.id, absolutePath: bookFiles.absolutePath, format: bookFiles.format })
      .from(books)
      .innerJoin(bookFiles, eq(bookFiles.id, books.primaryFileId))
      .where(and(eq(books.libraryId, libraryId), ne(books.status, 'missing')));
  }

  async findPrimaryBookFilesByBookId(bookId: number) {
    return this.db
      .select({
        id: bookFiles.id,
        bookId: bookFiles.bookId,
        libraryFolderId: bookFiles.libraryFolderId,
        absolutePath: bookFiles.absolutePath,
        relPath: bookFiles.relPath,
        ino: bookFiles.ino,
        sizeBytes: bookFiles.sizeBytes,
        mtime: bookFiles.mtime,
        fileHash: bookFiles.fileHash,
        role: bookFiles.role,
        sortOrder: bookFiles.sortOrder,
        durationSeconds: bookFiles.durationSeconds,
        createdAt: bookFiles.createdAt,
        updatedAt: bookFiles.updatedAt,
      })
      .from(books)
      .innerJoin(bookFiles, eq(bookFiles.id, books.primaryFileId))
      .where(eq(books.id, bookId));
  }

  /** One commit for the book and its metadata row: a full scan creates its books one after another. */
  async createBook(data: typeof books.$inferInsert) {
    return this.db.transaction(async (tx) => {
      const rows = await tx
        .insert(books)
        .values(data)
        .onConflictDoUpdate({
          target: [books.libraryId, books.folderPath],
          set: {
            // Keep processing rows hidden until candidate processing completes.
            // Only restore missing rows to present on conflict.
            status: sql`CASE WHEN ${books.status} = 'missing' THEN 'present' ELSE ${books.status} END`,
            updatedAt: new Date(),
          },
        })
        .returning();
      const book = rows[0]!;
      // Always create an empty metadata row so joins never return null.
      await tx.insert(bookMetadata).values({ bookId: book.id }).onConflictDoNothing();
      return book;
    });
  }

  async updateBookStatus(id: number, status: 'present' | 'missing') {
    await this.db.update(books).set({ status, updatedAt: new Date() }).where(eq(books.id, id));
  }

  async promoteProcessingBookToPresent(bookId: number): Promise<boolean> {
    const rows = await this.db
      .update(books)
      .set({ status: 'present', updatedAt: new Date() })
      .where(and(eq(books.id, bookId), eq(books.status, 'processing')))
      .returning({ id: books.id });
    return rows.length > 0;
  }

  async updateBookPrimaryFile(bookId: number, primaryFileId: number | null) {
    const primaryScope =
      primaryFileId == null
        ? sql`TRUE`
        : sql`EXISTS (SELECT 1 FROM ${bookFiles} WHERE ${bookFiles.id} = ${primaryFileId} AND ${bookFiles.bookId} = ${bookId})`;

    await this.db
      .update(books)
      .set({ primaryFileId, updatedAt: new Date() })
      .where(and(eq(books.id, bookId), sql`${books.primaryFileId} IS DISTINCT FROM ${primaryFileId}`, primaryScope));
  }

  async markBooksAsMissing(ids: number[]) {
    if (ids.length === 0) return;
    await this.db.update(books).set({ status: 'missing', updatedAt: new Date() }).where(inArray(books.id, ids));
  }

  // ── Book Files ─────────────────────────────────────────────────────────────

  async findBookFilesByLibraryFolder(libraryFolderId: number) {
    return this.db
      .select({
        id: bookFiles.id,
        bookId: bookFiles.bookId,
        absolutePath: bookFiles.absolutePath,
        relPath: bookFiles.relPath,
        ino: bookFiles.ino,
        sizeBytes: bookFiles.sizeBytes,
        mtime: bookFiles.mtime,
        fileHash: bookFiles.fileHash,
        format: bookFiles.format,
        role: bookFiles.role,
        sortOrder: bookFiles.sortOrder,
        durationSeconds: bookFiles.durationSeconds,
        mediaOverlayAvailable: bookFiles.mediaOverlayAvailable,
        mediaOverlayCheckedAt: bookFiles.mediaOverlayCheckedAt,
      })
      .from(bookFiles)
      .where(eq(bookFiles.libraryFolderId, libraryFolderId));
  }

  async findBookFileByHash(fileHash: string, libraryFolderId: number) {
    const [file] = await this.db
      .select()
      .from(bookFiles)
      .where(and(eq(bookFiles.fileHash, fileHash), eq(bookFiles.libraryFolderId, libraryFolderId)))
      .limit(1);
    return file ?? null;
  }

  async createBookFile(data: typeof bookFiles.$inferInsert) {
    const rows = await this.db.insert(bookFiles).values(data).returning();
    const created = rows[0]!;
    if (created.fileHash) {
      await this.db
        .update(koreaderDeviceProgress)
        .set({ bookFileId: created.id, orphaned: false, orphanedHash: null })
        .where(and(eq(koreaderDeviceProgress.orphanedHash, created.fileHash), eq(koreaderDeviceProgress.orphaned, true)));
    }
    return created;
  }

  async updateBookFile(
    id: number,
    data: Partial<typeof bookFiles.$inferInsert>,
    expected?: Pick<typeof bookFiles.$inferSelect, 'bookId' | 'absolutePath' | 'libraryFolderId' | 'updatedAt' | 'fileHash'>,
  ) {
    return this.db.transaction(async (tx) => {
      let previousBookId: number | null = null;
      if (expected || data.fileHash || data.bookId !== undefined) {
        const [previous] = await tx
          .select({
            fileHash: bookFiles.fileHash,
            bookId: bookFiles.bookId,
            updatedAt: bookFiles.updatedAt,
            path: bookFiles.absolutePath,
            libraryFolderId: bookFiles.libraryFolderId,
          })
          .from(bookFiles)
          .where(eq(bookFiles.id, id))
          .for('update');
        if (
          expected &&
          (!previous ||
            previous.updatedAt.getTime() !== expected.updatedAt.getTime() ||
            previous.bookId !== expected.bookId ||
            previous.fileHash !== expected.fileHash ||
            previous.path !== expected.absolutePath ||
            previous.libraryFolderId !== expected.libraryFolderId)
        )
          return;
        previousBookId = previous?.bookId ?? null;
        if (data.fileHash && previous?.fileHash && previous.fileHash !== data.fileHash) {
          await recordBookFileHashHistory(tx, id, previous.fileHash, 'rescan');
          // Positions from the replaced bytes cannot be interpreted in the new DOM.
          await tx
            .update(schema.readingProgress)
            .set({
              cfi: null,
              koreaderProgress: null,
              pageNumber: null,
              positionSeconds: null,
              mediaOverlayFragment: null,
              mediaOverlaySectionIndex: null,
              updatedAt: sql`${schema.readingProgress.updatedAt}`,
            })
            .where(eq(schema.readingProgress.bookFileId, id));
          await tx
            .update(koreaderDeviceProgress)
            .set({
              progress: null,
              chapterIndex: null,
              updatedAt: sql`${koreaderDeviceProgress.updatedAt}`,
            })
            .where(eq(koreaderDeviceProgress.bookFileId, id));
        }
      }
      const [file] = await tx
        .update(bookFiles)
        .set({ ...data, updatedAt: new Date() })
        .where(eq(bookFiles.id, id))
        .returning();
      if (file && data.bookId !== undefined && previousBookId !== null && previousBookId !== data.bookId) {
        await this.moveAudiobookProgressForReassignedFile(tx, id, previousBookId, data.bookId);
      }
      return file;
    });
  }

  private async moveAudiobookProgressForReassignedFile(
    tx: DbTransaction,
    fileId: number,
    previousBookId: number,
    destinationBookId: number,
  ): Promise<void> {
    const sourceRows = await tx
      .select()
      .from(audiobookProgress)
      .where(and(eq(audiobookProgress.bookId, previousBookId), eq(audiobookProgress.currentFileId, fileId)))
      .for('update');

    for (const source of sourceRows) {
      const [destination] = await tx
        .select()
        .from(audiobookProgress)
        .where(and(eq(audiobookProgress.userId, source.userId), eq(audiobookProgress.bookId, destinationBookId)))
        .for('update')
        .limit(1);

      if (!destination) {
        await tx
          .update(audiobookProgress)
          .set({
            bookId: destinationBookId,
            revision: sql`${audiobookProgress.revision} + 1`,
            operationId: null,
            manifestRevision: null,
            updatedAt: new Date(),
          })
          .where(and(eq(audiobookProgress.userId, source.userId), eq(audiobookProgress.bookId, previousBookId)));
        continue;
      }

      if (source.capturedAt > destination.capturedAt) {
        await tx
          .update(audiobookProgress)
          .set({
            currentFileId: source.currentFileId,
            positionSeconds: source.positionSeconds,
            percentage: source.percentage,
            capturedAt: source.capturedAt,
            clientKind: source.clientKind,
            revision: sql`${audiobookProgress.revision} + 1`,
            operationId: null,
            manifestRevision: null,
            updatedAt: new Date(),
          })
          .where(and(eq(audiobookProgress.userId, source.userId), eq(audiobookProgress.bookId, destinationBookId)));
      }

      await tx.delete(audiobookProgress).where(and(eq(audiobookProgress.userId, source.userId), eq(audiobookProgress.bookId, previousBookId)));
    }
  }

  async findBookFileByAbsolutePath(absolutePath: string, libraryId?: number) {
    const whereClause =
      libraryId == null ? eq(bookFiles.absolutePath, absolutePath) : and(eq(bookFiles.absolutePath, absolutePath), eq(books.libraryId, libraryId));
    const [row] = await this.db
      .select({
        file: bookFiles,
        libraryId: books.libraryId,
        primaryFileId: books.primaryFileId,
        libraryFolderPath: libraryFolders.path,
      })
      .from(bookFiles)
      .innerJoin(books, eq(books.id, bookFiles.bookId))
      .innerJoin(libraryFolders, eq(libraryFolders.id, bookFiles.libraryFolderId))
      .where(whereClause)
      .limit(1);
    return row ?? null;
  }

  async findBooksByFolderPath(folderPath: string, libraryId?: number) {
    const folderScope = or(eq(books.folderPath, folderPath), and(gte(books.folderPath, folderPath + '/'), lt(books.folderPath, folderPath + '0')));
    const whereClause = libraryId == null ? folderScope : and(eq(books.libraryId, libraryId), folderScope);
    return this.db.select().from(books).where(whereClause);
  }

  async findMissingBookByFolderPath(folderPath: string, libraryId?: number) {
    const whereClause =
      libraryId == null
        ? and(eq(books.folderPath, folderPath), eq(books.status, 'missing'))
        : and(eq(books.libraryId, libraryId), eq(books.folderPath, folderPath), eq(books.status, 'missing'));
    const [row] = await this.db.select().from(books).where(whereClause).limit(1);
    return row ?? null;
  }

  async findMissingBooksByFolderPath(folderPath: string, libraryId?: number) {
    const folderScope = or(eq(books.folderPath, folderPath), and(gte(books.folderPath, folderPath + '/'), lt(books.folderPath, folderPath + '0')));
    const whereClause =
      libraryId == null
        ? and(folderScope, eq(books.status, 'missing'))
        : and(eq(books.libraryId, libraryId), folderScope, eq(books.status, 'missing'));
    return this.db.select().from(books).where(whereClause);
  }

  async findMissingBooksForLibraries(libraryIds: number[]) {
    if (libraryIds.length === 0) return [];
    return this.db
      .select({
        id: books.id,
        libraryId: books.libraryId,
        libraryFolderId: books.libraryFolderId,
        folderPath: books.folderPath,
        libraryFolderPath: libraryFolders.path,
      })
      .from(books)
      .innerJoin(libraryFolders, eq(libraryFolders.id, books.libraryFolderId))
      .where(and(inArray(books.libraryId, libraryIds), eq(books.status, 'missing')));
  }

  async markBooksAsPresent(bookIds: number[]) {
    if (bookIds.length === 0) return;
    await this.db.update(books).set({ status: 'present', updatedAt: new Date() }).where(inArray(books.id, bookIds));
  }

  async moveBookToLibrary(bookId: number, libraryId: number, libraryFolderId: number, folderPath: string) {
    return this.db.transaction(async (tx): Promise<MoveBookToLibraryResult | null> => {
      const [current] = await tx
        .select({
          id: books.id,
          libraryId: books.libraryId,
          libraryFolderId: books.libraryFolderId,
          folderPath: books.folderPath,
          status: books.status,
          primaryFileId: books.primaryFileId,
        })
        .from(books)
        .where(eq(books.id, bookId))
        .for('update')
        .limit(1);
      if (!current) return null;

      const libraryChanged = current.libraryId !== libraryId;
      if (!libraryChanged && current.libraryFolderId === libraryFolderId && current.folderPath === folderPath && current.status === 'present') {
        return { ...current, previousLibraryId: current.libraryId, libraryChanged: false };
      }

      const [book] = await tx
        .update(books)
        .set({
          libraryId,
          libraryFolderId,
          folderPath,
          status: 'present',
          updatedAt: new Date(),
        })
        .where(eq(books.id, bookId))
        .returning({
          id: books.id,
          libraryId: books.libraryId,
          libraryFolderId: books.libraryFolderId,
          folderPath: books.folderPath,
          status: books.status,
          primaryFileId: books.primaryFileId,
        });
      if (book && libraryChanged) await bumpKoreaderHashRevisions(tx, [current.libraryId, libraryId]);
      return book ? { ...book, previousLibraryId: current.libraryId, libraryChanged } : null;
    });
  }

  async findBookFilesByBookId(bookId: number) {
    return this.db.select().from(bookFiles).where(eq(bookFiles.bookId, bookId));
  }

  async findBookFileFormats(bookId: number): Promise<Array<{ id: number; format: string | null }>> {
    return this.db.select({ id: bookFiles.id, format: bookFiles.format }).from(bookFiles).where(eq(bookFiles.bookId, bookId));
  }

  /**
   * Rewrites a book's stored audio positions after its track order changed: every user's audio
   * bookmarks, which hold a position from the start of the book, and the progress percentage, which
   * follows from it. Rows are locked so none is read under one order and written under the other.
   */
  async remapAudioPositions(
    bookId: number,
    remapPosition: (positionSeconds: number) => number | null,
    percentageAt: (fileId: number, offsetSeconds: number) => number | null,
  ): Promise<{ bookmarks: number; progress: number }> {
    return this.db.transaction(async (tx) => {
      let bookmarksUpdated = 0;
      const bookmarkRows = await tx
        .select({ id: bookmarks.id, positionSeconds: bookmarks.positionSeconds })
        .from(bookmarks)
        .where(and(eq(bookmarks.bookId, bookId), isNull(bookmarks.cfi), isNotNull(bookmarks.positionSeconds)))
        .for('update');
      for (const row of bookmarkRows) {
        const positionSeconds = remapPosition(row.positionSeconds!);
        if (positionSeconds === null || positionSeconds === row.positionSeconds) continue;
        await tx.update(bookmarks).set({ positionSeconds }).where(eq(bookmarks.id, row.id));
        bookmarksUpdated++;
      }

      let progressUpdated = 0;
      const progressRows = await tx
        .select({
          userId: audiobookProgress.userId,
          currentFileId: audiobookProgress.currentFileId,
          positionSeconds: audiobookProgress.positionSeconds,
          percentage: audiobookProgress.percentage,
        })
        .from(audiobookProgress)
        .where(eq(audiobookProgress.bookId, bookId))
        .for('update');
      for (const row of progressRows) {
        // A finished book stays finished: its last position was the end of the old order.
        if (row.percentage >= 100) continue;
        const percentage = percentageAt(row.currentFileId, row.positionSeconds);
        if (percentage === null || percentage === row.percentage) continue;
        await tx
          .update(audiobookProgress)
          .set({ percentage })
          .where(and(eq(audiobookProgress.userId, row.userId), eq(audiobookProgress.bookId, bookId)));
        progressUpdated++;
      }
      return { bookmarks: bookmarksUpdated, progress: progressUpdated };
    });
  }

  realignAudioTrackOrder(bookId: number): Promise<number> {
    return this.db.transaction((tx) => realignAudioTrackOrder(tx, bookId));
  }

  async findBookFilesByBookIds(bookIds: number[]): Promise<(typeof bookFiles.$inferSelect)[]> {
    if (bookIds.length === 0) return [];
    return this.db.select().from(bookFiles).where(inArray(bookFiles.bookId, bookIds));
  }

  async deleteBookFile(id: number) {
    const [file] = await this.db.select({ fileHash: bookFiles.fileHash }).from(bookFiles).where(eq(bookFiles.id, id)).limit(1);
    if (file?.fileHash) {
      await this.db
        .update(koreaderDeviceProgress)
        .set({ orphaned: true, orphanedHash: file.fileHash })
        .where(and(eq(koreaderDeviceProgress.bookFileId, id), eq(koreaderDeviceProgress.orphaned, false)));
    }
    await this.db.transaction((tx) => deleteBookFilesWithHashInvalidation(tx, eq(bookFiles.id, id), { keepReadingSessions: true }));
  }

  /** Whether any recorded file, in any library, has one of these inodes. */
  async hasBookFileWithAnyIno(inos: readonly bigint[]): Promise<boolean> {
    if (inos.length === 0) return false;
    const [row] = await this.db
      .select({ id: bookFiles.id })
      .from(bookFiles)
      .where(inArray(bookFiles.ino, [...inos]))
      .limit(1);
    return row !== undefined;
  }

  /** Whether any recorded file, in any library, has one of these fingerprints. */
  async hasBookFileWithAnyHash(fileHashes: readonly string[]): Promise<boolean> {
    if (fileHashes.length === 0) return false;
    const [row] = await this.db
      .select({ id: bookFiles.id })
      .from(bookFiles)
      .where(inArray(bookFiles.fileHash, [...fileHashes]))
      .limit(1);
    return row !== undefined;
  }

  async findBookFileWithContextByIno(ino: bigint, libraryId?: number) {
    const whereClause = libraryId == null ? eq(bookFiles.ino, ino) : and(eq(bookFiles.ino, ino), eq(books.libraryId, libraryId));
    const [row] = await this.db
      .select({
        file: bookFiles,
        libraryId: books.libraryId,
        bookStatus: books.status,
        folderPath: books.folderPath,
        libraryFolderPath: libraryFolders.path,
      })
      .from(bookFiles)
      .innerJoin(books, eq(books.id, bookFiles.bookId))
      .innerJoin(libraryFolders, eq(libraryFolders.id, bookFiles.libraryFolderId))
      .where(whereClause)
      .limit(1);
    return row ?? null;
  }

  async findMissingBookFileWithContextByIno(ino: bigint) {
    const [row] = await this.db
      .select({
        file: bookFiles,
        libraryId: books.libraryId,
        bookStatus: books.status,
        folderPath: books.folderPath,
        libraryFolderPath: libraryFolders.path,
      })
      .from(bookFiles)
      .innerJoin(books, eq(books.id, bookFiles.bookId))
      .innerJoin(libraryFolders, eq(libraryFolders.id, bookFiles.libraryFolderId))
      .where(and(eq(bookFiles.ino, ino), eq(books.status, 'missing')))
      .limit(1);
    return row ?? null;
  }

  async findBookFileWithContextByHash(fileHash: string) {
    const [row] = await this.db
      .select({
        file: bookFiles,
        libraryId: books.libraryId,
        bookStatus: books.status,
        folderPath: books.folderPath,
        libraryFolderPath: libraryFolders.path,
      })
      .from(bookFiles)
      .innerJoin(books, eq(books.id, bookFiles.bookId))
      .innerJoin(libraryFolders, eq(libraryFolders.id, bookFiles.libraryFolderId))
      .where(eq(bookFiles.fileHash, fileHash))
      .limit(1);
    return row ?? null;
  }

  async findPresentDuplicateBookFilesByHash(fileHash: string, sourceBookId: number) {
    return this.db
      .select({
        file: bookFiles,
        bookId: books.id,
        libraryId: books.libraryId,
        libraryFolderId: books.libraryFolderId,
        folderPath: books.folderPath,
        bookAddedAt: books.addedAt,
      })
      .from(bookFiles)
      .innerJoin(books, eq(books.id, bookFiles.bookId))
      .where(and(eq(bookFiles.fileHash, fileHash), eq(bookFiles.role, 'content'), eq(books.status, 'present'), ne(books.id, sourceBookId)));
  }

  async replaceDuplicateBookWithMovedBook(input: {
    sourceBookId: number;
    sourceFileId: number;
    duplicateBookId: number;
    duplicateFileId: number;
    /** Folds the duplicate into the moved book when readers have data on it; false leaves it to be deleted. */
    absorbDuplicate?: (tx: DbTransaction) => Promise<boolean>;
  }): Promise<{ bookId: number; libraryId: number; duplicateBookId: number } | null> {
    return this.db.transaction(async (tx) => {
      const [source] = await tx
        .select({
          bookId: books.id,
          fileId: bookFiles.id,
        })
        .from(bookFiles)
        .innerJoin(books, eq(books.id, bookFiles.bookId))
        .where(and(eq(books.id, input.sourceBookId), eq(bookFiles.id, input.sourceFileId), eq(books.status, 'missing')))
        .limit(1);
      if (!source) return null;

      const [duplicate] = await tx
        .select({
          file: bookFiles,
          bookId: books.id,
          libraryId: books.libraryId,
          libraryFolderId: books.libraryFolderId,
          folderPath: books.folderPath,
        })
        .from(bookFiles)
        .innerJoin(books, eq(books.id, bookFiles.bookId))
        .where(and(eq(books.id, input.duplicateBookId), eq(bookFiles.id, input.duplicateFileId), eq(books.status, 'present')))
        .limit(1);
      if (!duplicate || duplicate.bookId === input.sourceBookId) return null;

      const absorbed = input.absorbDuplicate ? await input.absorbDuplicate(tx) : false;
      if (!absorbed) await deleteBooksWithHashInvalidation(tx, eq(books.id, input.duplicateBookId));
      await tx
        .update(books)
        .set({
          libraryId: duplicate.libraryId,
          libraryFolderId: duplicate.libraryFolderId,
          folderPath: duplicate.folderPath,
          status: 'present',
          updatedAt: new Date(),
        })
        .where(eq(books.id, input.sourceBookId));
      await tx
        .update(bookFiles)
        .set({
          libraryFolderId: duplicate.libraryFolderId,
          absolutePath: duplicate.file.absolutePath,
          relPath: duplicate.file.relPath,
          ino: duplicate.file.ino,
          sizeBytes: duplicate.file.sizeBytes,
          mtime: duplicate.file.mtime,
          fileHash: duplicate.file.fileHash,
          format: duplicate.file.format,
          role: duplicate.file.role,
          sortOrder: duplicate.file.sortOrder,
          durationSeconds: duplicate.file.durationSeconds,
          updatedAt: new Date(),
        })
        .where(eq(bookFiles.id, input.sourceFileId));
      await tx
        .update(books)
        .set({
          primaryFileId: input.sourceFileId,
          updatedAt: new Date(),
        })
        .where(eq(books.id, input.sourceBookId));

      return { bookId: input.sourceBookId, libraryId: duplicate.libraryId, duplicateBookId: input.duplicateBookId };
    });
  }

  async findMissingBookFileWithContextByHash(fileHash: string) {
    const [row] = await this.db
      .select({
        file: bookFiles,
        libraryId: books.libraryId,
        bookStatus: books.status,
        folderPath: books.folderPath,
        libraryFolderPath: libraryFolders.path,
      })
      .from(bookFiles)
      .innerJoin(books, eq(books.id, bookFiles.bookId))
      .innerJoin(libraryFolders, eq(libraryFolders.id, bookFiles.libraryFolderId))
      .where(and(eq(bookFiles.fileHash, fileHash), eq(books.status, 'missing')))
      .limit(1);
    return row ?? null;
  }

  async updateBookFolderPath(bookId: number, folderPath: string) {
    await this.db.update(books).set({ folderPath, updatedAt: new Date() }).where(eq(books.id, bookId));
  }

  async findBookById(bookId: number) {
    const [row] = await this.db.select().from(books).where(eq(books.id, bookId)).limit(1);
    return row ?? null;
  }

  /** Present books of a library, counted once up front so a re-apply job reports a stable total. */
  async getRuleReapplyBounds(libraryId: number): Promise<{ total: number; maxId: number }> {
    const [row] = await this.db
      .select({ total: sql<number>`count(*)::int`, maxId: sql<number>`coalesce(max(${books.id}), 0)::int` })
      .from(books)
      .where(and(eq(books.libraryId, libraryId), eq(books.status, 'present')));
    return { total: row?.total ?? 0, maxId: row?.maxId ?? 0 };
  }

  async findRuleReapplyBookBatch(libraryId: number, afterId: number, maxId: number, limit: number) {
    return this.db
      .select({ id: books.id, primaryFileId: books.primaryFileId })
      .from(books)
      .where(and(eq(books.libraryId, libraryId), eq(books.status, 'present'), gt(books.id, afterId), lte(books.id, maxId)))
      .orderBy(asc(books.id))
      .limit(limit);
  }

  /** The libraries holding any of these books, each once. */
  async findLibraryIdsOfBooks(bookIds: readonly number[]): Promise<number[]> {
    const libraryIds = new Set<number>();
    for (const ids of chunk(bookIds, LIBRARY_LOOKUP_CHUNK)) {
      const rows = await this.db.selectDistinct({ libraryId: books.libraryId }).from(books).where(inArray(books.id, ids));
      for (const row of rows) libraryIds.add(row.libraryId);
    }
    return [...libraryIds];
  }

  async findBooksByIds(bookIds: number[]) {
    if (bookIds.length === 0) return [];
    return this.db
      .select({
        id: books.id,
        libraryId: books.libraryId,
        status: books.status,
      })
      .from(books)
      .where(inArray(books.id, bookIds));
  }

  async findBookCardData(bookIds: number[]) {
    if (bookIds.length === 0) return { rows: [], authorRows: [], fileRows: [], genreRows: [] };

    const [rows, authorRows, unrankedFileRows, genreRows] = await Promise.all([
      this.db
        .select({
          id: books.id,
          libraryId: books.libraryId,
          status: books.status,
          coverAspectRatio: libraries.coverAspectRatio,
          formatPriority: libraries.formatPriority,
          primaryFileId: books.primaryFileId,
          folderPath: books.folderPath,
          addedAt: books.addedAt,
          title: bookMetadata.title,
          seriesName: bookMetadata.seriesName,
          seriesIndex: bookMetadata.seriesIndex,
          publishedDate: bookMetadata.publishedDate,
          publishedYear: bookMetadata.publishedYear,
          language: bookMetadata.language,
          rating: bookMetadata.rating,
          coverSource: bookMetadata.coverSource,
          lockedFields: bookMetadata.lockedFields,
          subtitle: bookMetadata.subtitle,
          publisher: bookMetadata.publisher,
          editionName: bookMetadata.editionName,
          pageCount: bookMetadata.pageCount,
          isbn13: bookMetadata.isbn13,
          hardcoverId: bookMetadata.hardcoverId,
          hardcoverEditionId: bookMetadata.hardcoverEditionId,
        })
        .from(books)
        .innerJoin(libraries, eq(libraries.id, books.libraryId))
        .leftJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
        .where(inArray(books.id, bookIds)),
      this.db
        .select({ bookId: bookAuthors.bookId, name: authors.name })
        .from(bookAuthors)
        .innerJoin(authors, eq(authors.id, bookAuthors.authorId))
        .where(inArray(bookAuthors.bookId, bookIds))
        .orderBy(bookAuthors.displayOrder),
      this.db
        .select({
          bookId: bookFiles.bookId,
          id: bookFiles.id,
          format: bookFiles.format,
          role: bookFiles.role,
          sizeBytes: bookFiles.sizeBytes,
          mediaOverlayAvailable: bookFiles.mediaOverlayAvailable,
          mediaOverlayDurationSeconds: bookFiles.mediaOverlayDurationSeconds,
          mediaOverlayCheckedAt: bookFiles.mediaOverlayCheckedAt,
        })
        .from(bookFiles)
        .where(inArray(bookFiles.bookId, bookIds))
        .orderBy(asc(bookFiles.bookId), asc(bookFiles.sortOrder), asc(bookFiles.id)),
      this.db
        .select({ bookId: bookGenres.bookId, name: genres.name })
        .from(bookGenres)
        .innerJoin(genres, eq(genres.id, bookGenres.genreId))
        .where(inArray(bookGenres.bookId, bookIds)),
    ]);

    const fileRows = rankFileRowsByBook(
      unrankedFileRows,
      new Map(rows.map((row) => [row.id, { formatPriority: row.formatPriority as string[] | null, primaryFileId: row.primaryFileId }])),
    );
    return { rows, authorRows, fileRows, genreRows };
  }

  // ── Dir Scan State (Incremental Scan) ────────────────────────────────────

  async findDirScanStateSnapshot(libraryFolderId: number): Promise<{ version: number; mtimes: Map<string, number> } | null> {
    const rows = await this.db
      .select({
        version: libraryFolders.scanStateVersion,
        dirPath: schema.libraryDirScanState.dirPath,
        lastSeenMtimeMs: schema.libraryDirScanState.lastSeenMtimeMs,
      })
      .from(libraryFolders)
      .leftJoin(schema.libraryDirScanState, eq(schema.libraryDirScanState.libraryFolderId, libraryFolders.id))
      .where(eq(libraryFolders.id, libraryFolderId));
    const first = rows[0];
    if (!first) return null;

    const mtimes = new Map<string, number>();
    for (const row of rows) {
      if (row.dirPath !== null && row.lastSeenMtimeMs !== null) mtimes.set(row.dirPath, row.lastSeenMtimeMs);
    }
    return { version: first.version, mtimes };
  }

  async persistDirScanState(
    libraryFolderId: number,
    expectedVersion: number,
    entries: Array<{ dirPath: string; mtimeMs: number }>,
  ): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const [folder] = await tx
        .select({ version: libraryFolders.scanStateVersion })
        .from(libraryFolders)
        .where(eq(libraryFolders.id, libraryFolderId))
        .for('update');
      if (!folder || folder.version !== expectedVersion) return false;

      await this.upsertDirScanState(tx, libraryFolderId, entries);
      await this.deleteStaleDirScanState(tx, libraryFolderId, new Set(entries.map((entry) => entry.dirPath)));
      return true;
    });
  }

  private async upsertDirScanState(tx: DbTransaction, libraryFolderId: number, entries: Array<{ dirPath: string; mtimeMs: number }>): Promise<void> {
    if (entries.length === 0) return;
    const CHUNK = 500;
    for (let i = 0; i < entries.length; i += CHUNK) {
      const chunk = entries.slice(i, i + CHUNK);
      await tx
        .insert(schema.libraryDirScanState)
        .values(chunk.map((e) => ({ libraryFolderId, dirPath: e.dirPath, lastSeenMtimeMs: Math.round(e.mtimeMs) })))
        .onConflictDoUpdate({
          target: [schema.libraryDirScanState.libraryFolderId, schema.libraryDirScanState.dirPath],
          set: { lastSeenMtimeMs: sql`excluded.last_seen_mtime_ms` },
        });
    }
  }

  private async deleteStaleDirScanState(tx: DbTransaction, libraryFolderId: number, validPaths: Set<string>): Promise<void> {
    if (validPaths.size === 0) {
      await tx.delete(schema.libraryDirScanState).where(eq(schema.libraryDirScanState.libraryFolderId, libraryFolderId));
      return;
    }
    const allRows = await tx
      .select({ id: schema.libraryDirScanState.id, dirPath: schema.libraryDirScanState.dirPath })
      .from(schema.libraryDirScanState)
      .where(eq(schema.libraryDirScanState.libraryFolderId, libraryFolderId));
    const staleIds = allRows.filter((r) => !validPaths.has(r.dirPath)).map((r) => r.id);
    if (staleIds.length === 0) return;
    const CHUNK = 500;
    for (let i = 0; i < staleIds.length; i += CHUNK) {
      await tx.delete(schema.libraryDirScanState).where(inArray(schema.libraryDirScanState.id, staleIds.slice(i, i + CHUNK)));
    }
  }

  async clearDirScanState(libraryFolderId: number): Promise<number | null> {
    return this.db.transaction(async (tx) => {
      const [folder] = await tx
        .update(libraryFolders)
        .set({ scanStateVersion: sql`${libraryFolders.scanStateVersion} + 1` })
        .where(eq(libraryFolders.id, libraryFolderId))
        .returning({ version: libraryFolders.scanStateVersion });
      if (!folder) return null;

      await tx.delete(schema.libraryDirScanState).where(eq(schema.libraryDirScanState.libraryFolderId, libraryFolderId));
      return folder.version;
    });
  }
}
