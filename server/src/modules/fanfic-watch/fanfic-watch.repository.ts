import { Inject, Injectable } from '@nestjs/common';
import { and, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { DB } from '../../db';
import * as schema from '../../db/schema';
import { bookFiles, bookMetadata, books, fanficWatches, libraries, readingProgress } from '../../db/schema';

type Db = NodePgDatabase<typeof schema>;

export type FanficWatchRow = typeof fanficWatches.$inferSelect;
export type NewFanficWatch = typeof fanficWatches.$inferInsert;

@Injectable()
export class FanficWatchRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  findByUserAndBook(userId: number, bookId: number) {
    return this.db.query.fanficWatches.findFirst({
      where: and(eq(fanficWatches.userId, userId), eq(fanficWatches.bookId, bookId)),
    });
  }

  async listForUser(
    userId: number,
    filters: { enabled?: boolean; updateAvailable?: boolean; pendingPull?: boolean },
  ): Promise<
    Array<
      FanficWatchRow & {
        libraryId: number;
        organizationMode: string;
        bookTitle: string | null;
      }
    >
  > {
    const predicates = [eq(fanficWatches.userId, userId)];
    if (filters.enabled !== undefined) predicates.push(eq(fanficWatches.enabled, filters.enabled));
    if (filters.updateAvailable !== undefined) predicates.push(eq(fanficWatches.updateAvailable, filters.updateAvailable));
    if (filters.pendingPull === true) predicates.push(isNotNull(fanficWatches.pullRequestedAt));

    return this.db
      .select({
        id: fanficWatches.id,
        userId: fanficWatches.userId,
        bookId: fanficWatches.bookId,
        enabled: fanficWatches.enabled,
        sourceUrl: fanficWatches.sourceUrl,
        site: fanficWatches.site,
        baselineChapterCount: fanficWatches.baselineChapterCount,
        baselineUpdatedAt: fanficWatches.baselineUpdatedAt,
        baselineWordCount: fanficWatches.baselineWordCount,
        remoteChapterCount: fanficWatches.remoteChapterCount,
        remoteUpdatedAt: fanficWatches.remoteUpdatedAt,
        remoteWordCount: fanficWatches.remoteWordCount,
        updateAvailable: fanficWatches.updateAvailable,
        updateAvailableAt: fanficWatches.updateAvailableAt,
        dismissedRemoteChapterCount: fanficWatches.dismissedRemoteChapterCount,
        lastCheckedAt: fanficWatches.lastCheckedAt,
        pullRequestedAt: fanficWatches.pullRequestedAt,
        lastPulledAt: fanficWatches.lastPulledAt,
        createdAt: fanficWatches.createdAt,
        updatedAt: fanficWatches.updatedAt,
        libraryId: books.libraryId,
        organizationMode: libraries.organizationMode,
        bookTitle: bookMetadata.title,
      })
      .from(fanficWatches)
      .innerJoin(books, eq(books.id, fanficWatches.bookId))
      .innerJoin(libraries, eq(libraries.id, books.libraryId))
      .leftJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .where(and(...predicates)!);
  }

  async findUpdateAvailableBookIds(userId: number, bookIds: number[]): Promise<Set<number>> {
    if (bookIds.length === 0) return new Set();
    const rows = await this.db
      .select({ bookId: fanficWatches.bookId })
      .from(fanficWatches)
      .where(
        and(
          eq(fanficWatches.userId, userId),
          eq(fanficWatches.enabled, true),
          eq(fanficWatches.updateAvailable, true),
          inArray(fanficWatches.bookId, bookIds),
        )!,
      );
    return new Set(rows.map((row) => row.bookId));
  }

  async insert(values: NewFanficWatch): Promise<FanficWatchRow> {
    const [row] = await this.db.insert(fanficWatches).values(values).returning();
    return row!;
  }

  async update(id: number, values: Partial<NewFanficWatch>): Promise<FanficWatchRow> {
    const [row] = await this.db
      .update(fanficWatches)
      .set({ ...values, updatedAt: new Date() })
      .where(eq(fanficWatches.id, id))
      .returning();
    return row!;
  }

  async findBookPlacement(bookId: number) {
    const [row] = await this.db
      .select({
        bookId: books.id,
        libraryId: books.libraryId,
        primaryFileId: books.primaryFileId,
        organizationMode: libraries.organizationMode,
        readOnly: libraries.readOnly,
        folderPath: books.folderPath,
        title: bookMetadata.title,
      })
      .from(books)
      .innerJoin(libraries, eq(libraries.id, books.libraryId))
      .leftJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .where(eq(books.id, bookId))
      .limit(1);
    return row ?? null;
  }

  async findEpubFile(bookId: number, preferredFileId?: number | null) {
    const rows = await this.db
      .select({
        id: bookFiles.id,
        format: bookFiles.format,
        absolutePath: bookFiles.absolutePath,
        fileHash: bookFiles.fileHash,
        role: bookFiles.role,
      })
      .from(bookFiles)
      .where(eq(bookFiles.bookId, bookId));
    const epubs = rows.filter((row) => {
      const format = row.format?.toLowerCase();
      return format === 'epub' || format === 'kepub';
    });
    if (epubs.length === 0) return null;
    if (preferredFileId != null) {
      const preferred = epubs.find((row) => row.id === preferredFileId);
      if (preferred) return preferred;
    }
    return epubs.find((row) => row.role === 'primary') ?? epubs[0]!;
  }

  findProgressForFile(fileId: number) {
    return this.db
      .select({
        userId: readingProgress.userId,
        percentage: readingProgress.percentage,
        cfi: readingProgress.cfi,
      })
      .from(readingProgress)
      .where(eq(readingProgress.bookFileId, fileId));
  }

  async clearLocatorsAndSetPercentage(fileId: number, updates: Array<{ userId: number; percentage: number | null }>): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx
        .update(readingProgress)
        .set({
          cfi: null,
          koreaderProgress: null,
          pageNumber: null,
          positionSeconds: null,
          mediaOverlayFragment: null,
          mediaOverlaySectionIndex: null,
          updatedAt: sql`${readingProgress.updatedAt}`,
        })
        .where(eq(readingProgress.bookFileId, fileId));

      for (const update of updates) {
        if (update.percentage == null) continue;
        await tx
          .update(readingProgress)
          .set({
            percentage: update.percentage,
            updatedAt: new Date(),
            textUpdatedAt: new Date(),
          })
          .where(and(eq(readingProgress.bookFileId, fileId), eq(readingProgress.userId, update.userId))!);
      }
    });
  }
}
