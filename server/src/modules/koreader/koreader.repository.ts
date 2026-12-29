import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, desc, eq, gte, inArray, lte, notExists, or, sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import type { ContentFilterRules, ReadAloudDeliveryPreference } from '@bookorbit/types';
import { chunk } from '../../common/utils/batch.utils';
import { buildContentFilterClauses } from '../../common/utils/content-filter-sql.utils';
import { DB } from '../../db';
import * as schema from '../../db/schema';

type Db = NodePgDatabase<typeof schema>;
type ResolvedBookFileByHash = { id: number; bookId: number; libraryId: number; format: string | null; progressCompatible?: boolean };
type ResolvedBookFileByHashes = { bookFileId: number; bookId: number; libraryId: number; format: string | null; progressCompatible?: boolean };
type KoreaderUnmatchedSource = 'current_file' | 'file' | 'statistics';
type KoreaderUnmatchedCandidate = {
  hash: string;
  title?: string | null;
  authors?: string | null;
  lastOpen?: number | null;
  source?: KoreaderUnmatchedSource;
  metadataAmbiguous?: boolean;
  manualLinkRequested?: boolean;
};
type KoreaderHashLinkMetadata = {
  title?: string | null;
  authors?: string | null;
  lastOpen?: number | null;
};

type HashedResolvedBookFile = ResolvedBookFileByHashes & { hash: string | null };

function compatibleProgressHash(hash: string | SQLWrapper) {
  return sql<boolean>`coalesce(${schema.bookFiles.fileHash} = ${hash}, false) or exists (
    select 1 from ${schema.bookFileHashHistory} delivered_hash
    where delivered_hash.book_file_id = ${schema.bookFiles.id} and delivered_hash.file_hash = ${hash}
      and delivered_hash.reason = 'kobo_download' and not exists (
        select 1 from ${schema.bookFileHashHistory} source_change
        where source_change.book_file_id = delivered_hash.book_file_id
          and source_change.reason <> 'kobo_download' and source_change.created_at >= delivered_hash.created_at
      )
  )`;
}

function resolveUniqueBook<T extends { bookId: number }>(rows: T[]): T | null {
  const first = rows[0];
  if (!first) return null;
  return rows.every((row) => row.bookId === first.bookId) ? first : null;
}

function addUnambiguousHashMatches(rows: HashedResolvedBookFile[], result: Map<string, ResolvedBookFileByHashes>): void {
  const rowsByHash = new Map<string, HashedResolvedBookFile[]>();

  for (const row of rows) {
    if (!row.hash) continue;
    const matches = rowsByHash.get(row.hash);
    if (matches) matches.push(row);
    else rowsByHash.set(row.hash, [row]);
  }

  for (const [hash, matches] of rowsByHash) {
    const resolved = resolveUniqueBook(matches);
    if (resolved) {
      result.set(hash, {
        bookFileId: resolved.bookFileId,
        bookId: resolved.bookId,
        libraryId: resolved.libraryId,
        format: resolved.format,
        ...(resolved.progressCompatible === false ? { progressCompatible: false } : {}),
      });
    }
  }
}

/**
 * What a shared position pushed by KOReader is called. A pull normally answers from the device's own
 * row, which carries its name; this covers the shared row once something other than reading made it
 * the newer of the two, such as a released reset, and the copies of a book the push carried along.
 */
export const KOREADER_CLIENT_LABEL = 'KOReader';

export interface ReadingProgressUpsert {
  bookFileId: number;
  userId: number;
  percentage: number;
  /** Reflowable position converted from the device xpointer; null for paged formats or a failed conversion. */
  cfi?: string | null;
  /** The device position string verbatim, so the next pull hands KOReader back what it sent. */
  xpointer?: string | null;
  /** 1-based page for paged formats; null for reflowable and audio. */
  pageNumber?: number | null;
  /** Server time when the push arrived, shared with its per-device row. */
  receivedAt?: Date;
  /** Time of the text move, which can differ from when it was received. */
  readAt?: Date;
  /** When the reading happened, for last_read_at; defaults to readAt. Never moves the stored value back. */
  lastReadAt?: Date;
}

export interface DeviceProgressUpsert {
  bookFileId: number;
  userId: number;
  device: string;
  deviceId: string;
  percentage: number;
  progress: string | null;
  chapterIndex: number | null;
  syncTimestamp: number | null;
}

const BATCH_QUERY_SIZE = 200;

@Injectable()
export class KoreaderRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  async findKoreaderUser(userId: number) {
    return this.db.query.koreaderUsers.findFirst({
      where: eq(schema.koreaderUsers.userId, userId),
    });
  }

  async findKoreaderCatalogPreferences(userId: number): Promise<{ hideAudioOnlyBooks: boolean } | undefined> {
    const [row] = await this.db
      .select({ hideAudioOnlyBooks: schema.koreaderUsers.hideAudioOnlyBooks })
      .from(schema.koreaderUsers)
      .where(eq(schema.koreaderUsers.userId, userId))
      .limit(1);
    return row;
  }

  async findKoreaderUserByUsername(username: string) {
    return this.db.query.koreaderUsers.findFirst({
      where: eq(schema.koreaderUsers.username, username),
    });
  }

  async createKoreaderUser(data: {
    userId: number;
    username: string;
    passwordHash: string;
    passwordMd5: string;
    readAloudDelivery?: ReadAloudDeliveryPreference;
  }) {
    const [row] = await this.db.insert(schema.koreaderUsers).values(data).returning();
    return row!;
  }

  async updateKoreaderUser(
    userId: number,
    data: Partial<{
      username: string;
      passwordHash: string;
      passwordMd5: string;
      syncEnabled: boolean;
      readAloudDelivery: ReadAloudDeliveryPreference;
    }>,
  ) {
    await this.db.update(schema.koreaderUsers).set(data).where(eq(schema.koreaderUsers.userId, userId));
  }

  async getDeviceDeliverySettings(userId: number, deviceId: string) {
    return this.db.query.koreaderDeviceDeliverySettings.findFirst({
      where: and(eq(schema.koreaderDeviceDeliverySettings.userId, userId), eq(schema.koreaderDeviceDeliverySettings.deviceId, deviceId)),
    });
  }

  async getDeviceDeliverySettingsForDevices(userId: number, deviceIds: string[]) {
    const rows: (typeof schema.koreaderDeviceDeliverySettings.$inferSelect)[] = [];
    for (const batch of chunk([...new Set(deviceIds)], BATCH_QUERY_SIZE)) {
      rows.push(
        ...(await this.db
          .select()
          .from(schema.koreaderDeviceDeliverySettings)
          .where(and(eq(schema.koreaderDeviceDeliverySettings.userId, userId), inArray(schema.koreaderDeviceDeliverySettings.deviceId, batch)))),
      );
    }
    return rows;
  }

  async setDeviceDeliverySettings(userId: number, deviceId: string, variant: ReadAloudDeliveryPreference, migrateOnly = false) {
    await this.db.transaction(async (tx) => {
      const [credential] = await tx.select().from(schema.koreaderUsers).where(eq(schema.koreaderUsers.userId, userId)).for('update');
      if (!credential) throw new NotFoundException('KOReader credentials not found');
      // Locking the credential makes migration atomic with a web default change.
      const values = {
        userId,
        credentialId: credential.id,
        deviceId,
        readAloudDelivery: migrateOnly && credential.readAloudDelivery ? null : variant,
      };
      const insert = tx.insert(schema.koreaderDeviceDeliverySettings).values(values);
      if (migrateOnly) await insert.onConflictDoNothing();
      else
        await insert.onConflictDoUpdate({
          target: [schema.koreaderDeviceDeliverySettings.userId, schema.koreaderDeviceDeliverySettings.deviceId],
          set: { readAloudDelivery: variant, updatedAt: new Date() },
        });
    });
  }

  async deleteKoreaderUser(userId: number) {
    await this.db.delete(schema.koreaderUsers).where(eq(schema.koreaderUsers.userId, userId));
  }

  // KOReader's partial hash can collide for different files. Same-book matches have a safe
  // deterministic fallback, while a user-scoped hash link preserves the exact downloaded file.
  async resolveBookFileByHash(hash: string, accessibleLibraryIds: number[] | null, userId?: number): Promise<ResolvedBookFileByHash | null> {
    if (accessibleLibraryIds !== null && accessibleLibraryIds.length === 0) return null;

    const libraryFilter = accessibleLibraryIds ? inArray(schema.books.libraryId, accessibleLibraryIds) : undefined;

    const byFileHash = await this.db
      .selectDistinctOn([schema.bookFiles.bookId], {
        id: schema.bookFiles.id,
        bookId: schema.bookFiles.bookId,
        libraryId: schema.books.libraryId,
        format: schema.bookFiles.format,
      })
      .from(schema.bookFiles)
      .innerJoin(schema.books, eq(schema.books.id, schema.bookFiles.bookId))
      .where(and(eq(schema.bookFiles.fileHash, hash), libraryFilter))
      .orderBy(asc(schema.bookFiles.bookId), asc(schema.bookFiles.id))
      .limit(2);

    const byFileHashHistory = await this.db
      .selectDistinctOn([schema.bookFiles.bookId], {
        id: schema.bookFiles.id,
        bookId: schema.bookFiles.bookId,
        libraryId: schema.books.libraryId,
        format: schema.bookFiles.format,
        progressCompatible: compatibleProgressHash(schema.bookFileHashHistory.fileHash),
      })
      .from(schema.bookFileHashHistory)
      .innerJoin(schema.bookFiles, eq(schema.bookFiles.id, schema.bookFileHashHistory.bookFileId))
      .innerJoin(schema.books, eq(schema.books.id, schema.bookFiles.bookId))
      .where(and(eq(schema.bookFileHashHistory.fileHash, hash), libraryFilter))
      .orderBy(asc(schema.bookFiles.bookId), asc(schema.bookFiles.id))
      .limit(2);

    // A delivered variant can collide with another book's current hash. Both sources must
    // agree before a device's progress can be assigned, even when a current hash exists.
    const candidates: ResolvedBookFileByHash[] = [...byFileHash];
    for (const row of byFileHashHistory) {
      if (!candidates.some((candidate) => candidate.id === row.id)) candidates.push(row);
    }
    if (userId !== undefined) {
      const manual = await this.resolveManualBookFileByHash(hash, accessibleLibraryIds, userId);
      if (manual) return manual;
    }
    const resolved = resolveUniqueBook(candidates);
    return resolved?.progressCompatible === true
      ? { id: resolved.id, bookId: resolved.bookId, libraryId: resolved.libraryId, format: resolved.format }
      : resolved;
  }

  async resolveBookFilesByHashes(
    hashes: string[],
    accessibleLibraryIds: number[] | null,
    userId?: number,
  ): Promise<Map<string, ResolvedBookFileByHashes>> {
    const result = new Map<string, ResolvedBookFileByHashes>();
    if (hashes.length === 0) return result;
    if (accessibleLibraryIds !== null && accessibleLibraryIds.length === 0) return result;

    const libraryFilter = accessibleLibraryIds ? inArray(schema.books.libraryId, accessibleLibraryIds) : undefined;

    const direct = await this.db
      .select({
        hash: schema.bookFiles.fileHash,
        bookFileId: schema.bookFiles.id,
        bookId: schema.bookFiles.bookId,
        libraryId: schema.books.libraryId,
        format: schema.bookFiles.format,
      })
      .from(schema.bookFiles)
      .innerJoin(schema.books, eq(schema.books.id, schema.bookFiles.bookId))
      .where(and(inArray(schema.bookFiles.fileHash, hashes), libraryFilter))
      .orderBy(asc(schema.bookFiles.id));

    const history = await this.db
      .select({
        hash: schema.bookFileHashHistory.fileHash,
        bookFileId: schema.bookFiles.id,
        bookId: schema.bookFiles.bookId,
        libraryId: schema.books.libraryId,
        format: schema.bookFiles.format,
        progressCompatible: compatibleProgressHash(schema.bookFileHashHistory.fileHash),
      })
      .from(schema.bookFileHashHistory)
      .innerJoin(schema.bookFiles, eq(schema.bookFiles.id, schema.bookFileHashHistory.bookFileId))
      .innerJoin(schema.books, eq(schema.books.id, schema.bookFiles.bookId))
      .where(and(inArray(schema.bookFileHashHistory.fileHash, hashes), libraryFilter))
      .orderBy(asc(schema.bookFiles.id));

    const uniqueFiles = new Map<string, HashedResolvedBookFile>();
    for (const row of [...direct, ...history]) {
      const key = `${row.hash}:${row.bookFileId}`;
      if (!uniqueFiles.has(key)) uniqueFiles.set(key, row);
    }
    const candidates = [...uniqueFiles.values()];
    addUnambiguousHashMatches(candidates, result);
    if (userId === undefined) return result;

    const manualLinks = await this.db
      .select({
        hash: schema.koreaderBookHashLinks.hash,
        bookFileId: schema.bookFiles.id,
        bookId: schema.bookFiles.bookId,
        libraryId: schema.books.libraryId,
        format: schema.bookFiles.format,
        progressCompatible: compatibleProgressHash(schema.koreaderBookHashLinks.hash),
      })
      .from(schema.koreaderBookHashLinks)
      .innerJoin(schema.bookFiles, eq(schema.bookFiles.id, schema.koreaderBookHashLinks.bookFileId))
      .innerJoin(schema.books, eq(schema.books.id, schema.bookFiles.bookId))
      .where(and(eq(schema.koreaderBookHashLinks.userId, userId), inArray(schema.koreaderBookHashLinks.hash, hashes), libraryFilter));

    for (const row of manualLinks) {
      result.set(row.hash, {
        bookFileId: row.bookFileId,
        bookId: row.bookId,
        libraryId: row.libraryId,
        format: row.format,
        ...(row.progressCompatible === false ? { progressCompatible: false } : {}),
      });
    }

    return result;
  }

  private async resolveManualBookFileByHash(
    hash: string,
    accessibleLibraryIds: number[] | null,
    userId: number,
  ): Promise<ResolvedBookFileByHash | null> {
    const libraryFilter = accessibleLibraryIds ? inArray(schema.books.libraryId, accessibleLibraryIds) : undefined;
    const [byManualLink] = await this.db
      .select({
        id: schema.bookFiles.id,
        bookId: schema.bookFiles.bookId,
        libraryId: schema.books.libraryId,
        format: schema.bookFiles.format,
        progressCompatible: compatibleProgressHash(hash),
      })
      .from(schema.koreaderBookHashLinks)
      .innerJoin(schema.bookFiles, eq(schema.bookFiles.id, schema.koreaderBookHashLinks.bookFileId))
      .innerJoin(schema.books, eq(schema.books.id, schema.bookFiles.bookId))
      .where(and(eq(schema.koreaderBookHashLinks.userId, userId), eq(schema.koreaderBookHashLinks.hash, hash), libraryFilter))
      .limit(1);

    if (!byManualLink) return null;
    const { progressCompatible, ...file } = byManualLink;
    return progressCompatible === false ? { ...file, progressCompatible: false } : file;
  }

  async upsertUnmatchedBooks(userId: number, candidates: KoreaderUnmatchedCandidate[], deviceId?: string): Promise<void> {
    if (candidates.length === 0) return;

    const now = new Date();
    const incomingSourceRank = sql<number>`case excluded.source when 'current_file' then 2 when 'file' then 1 else 0 end`;
    const storedSourceRank = sql<number>`case ${schema.koreaderUnmatchedBooks.source} when 'current_file' then 2 when 'file' then 1 else 0 end`;

    await this.db.transaction(async (tx) => {
      await tx
        .insert(schema.koreaderUnmatchedBooks)
        .values(
          candidates.map((candidate) => ({
            userId,
            hash: candidate.hash,
            title: candidate.title?.trim() || null,
            authors: candidate.authors?.trim() || null,
            lastOpen: candidate.lastOpen ?? null,
            source: candidate.source ?? 'statistics',
            metadataAmbiguous: candidate.metadataAmbiguous ?? false,
            manualLinkRequested: candidate.manualLinkRequested ?? false,
            lastSeenAt: now,
          })),
        )
        .onConflictDoUpdate({
          target: [schema.koreaderUnmatchedBooks.userId, schema.koreaderUnmatchedBooks.hash],
          set: {
            title: sql`
              case
                when ${incomingSourceRank} >= ${storedSourceRank} then coalesce(excluded.title, ${schema.koreaderUnmatchedBooks.title})
                else coalesce(${schema.koreaderUnmatchedBooks.title}, excluded.title)
              end
            `,
            authors: sql`
              case
                when ${incomingSourceRank} >= ${storedSourceRank} then coalesce(excluded.authors, ${schema.koreaderUnmatchedBooks.authors})
                else coalesce(${schema.koreaderUnmatchedBooks.authors}, excluded.authors)
              end
            `,
            lastOpen: sql`
              case
                when excluded.last_open is null then ${schema.koreaderUnmatchedBooks.lastOpen}
                when ${schema.koreaderUnmatchedBooks.lastOpen} is null then excluded.last_open
                else greatest(excluded.last_open, ${schema.koreaderUnmatchedBooks.lastOpen})
              end
            `,
            source: sql`
              case
                when ${schema.koreaderUnmatchedBooks.manualLinkRequested} then 'file'
                when ${incomingSourceRank} >= ${storedSourceRank} then excluded.source
                else ${schema.koreaderUnmatchedBooks.source}
              end
            `,
            metadataAmbiguous: sql`
              case
                when ${schema.koreaderUnmatchedBooks.manualLinkRequested} then false
                when ${incomingSourceRank} >= ${storedSourceRank} then excluded.metadata_ambiguous
                else ${schema.koreaderUnmatchedBooks.metadataAmbiguous}
              end
            `,
            manualLinkRequested: sql`${schema.koreaderUnmatchedBooks.manualLinkRequested} or excluded.manual_link_requested`,
            lastSeenAt: now,
          },
        });

      if (!deviceId) return;

      await tx
        .insert(schema.koreaderUnmatchedBookDevices)
        .values(candidates.map((candidate) => ({ userId, hash: candidate.hash, deviceId, lastSeenAt: now })))
        .onConflictDoUpdate({
          target: [
            schema.koreaderUnmatchedBookDevices.userId,
            schema.koreaderUnmatchedBookDevices.hash,
            schema.koreaderUnmatchedBookDevices.deviceId,
          ],
          set: { lastSeenAt: now },
        });
    });
  }

  async clearUnmatchedBooks(userId: number, hashes: string[], includeManualRequests = false): Promise<void> {
    if (hashes.length === 0) return;
    await this.db
      .delete(schema.koreaderUnmatchedBooks)
      .where(
        and(
          eq(schema.koreaderUnmatchedBooks.userId, userId),
          inArray(schema.koreaderUnmatchedBooks.hash, hashes),
          includeManualRequests ? undefined : eq(schema.koreaderUnmatchedBooks.manualLinkRequested, false),
        ),
      );
  }

  async dismissUnmatchedBook(userId: number, hash: string) {
    // The koreader_unmatched_book_devices FK is ON DELETE CASCADE, so removing this row also
    // clears any device associations for it - no separate cleanup needed here.
    const [row] = await this.db
      .delete(schema.koreaderUnmatchedBooks)
      .where(and(eq(schema.koreaderUnmatchedBooks.userId, userId), eq(schema.koreaderUnmatchedBooks.hash, hash)))
      .returning({ hash: schema.koreaderUnmatchedBooks.hash });
    return row ?? null;
  }

  async dismissAllUnmatchedBooks(userId: number): Promise<number> {
    // Scoped to the same source/ambiguity filter as listUnmatchedBooks so this only clears what
    // the "Unmatched Books" list actually shows the user - not internal statistics-only or
    // ambiguous candidates that were never surfaced.
    const rows = await this.db
      .delete(schema.koreaderUnmatchedBooks)
      .where(
        and(
          eq(schema.koreaderUnmatchedBooks.userId, userId),
          inArray(schema.koreaderUnmatchedBooks.source, ['current_file', 'file']),
          eq(schema.koreaderUnmatchedBooks.metadataAmbiguous, false),
        ),
      )
      .returning({ hash: schema.koreaderUnmatchedBooks.hash });
    return rows.length;
  }

  async listUnmatchedBooks(userId: number, limit: number) {
    return this.db
      .select()
      .from(schema.koreaderUnmatchedBooks)
      .where(
        and(
          eq(schema.koreaderUnmatchedBooks.userId, userId),
          inArray(schema.koreaderUnmatchedBooks.source, ['current_file', 'file']),
          eq(schema.koreaderUnmatchedBooks.metadataAmbiguous, false),
        ),
      )
      .orderBy(desc(schema.koreaderUnmatchedBooks.lastSeenAt))
      .limit(limit);
  }

  async getUnmatchedBook(userId: number, hash: string) {
    const [row] = await this.db
      .select()
      .from(schema.koreaderUnmatchedBooks)
      .where(and(eq(schema.koreaderUnmatchedBooks.userId, userId), eq(schema.koreaderUnmatchedBooks.hash, hash)))
      .limit(1);
    return row ?? null;
  }

  async listBookHashLinks(userId: number, limit: number, accessibleLibraryIds: number[] | null) {
    if (accessibleLibraryIds !== null && accessibleLibraryIds.length === 0) return [];

    const libraryFilter = accessibleLibraryIds ? inArray(schema.books.libraryId, accessibleLibraryIds) : undefined;
    const rows = await this.db
      .select({
        hash: schema.koreaderBookHashLinks.hash,
        bookFileId: schema.bookFiles.id,
        bookId: schema.bookFiles.bookId,
        bookTitle: schema.bookMetadata.title,
        koreaderTitle: schema.koreaderBookHashLinks.koreaderTitle,
        koreaderAuthors: schema.koreaderBookHashLinks.koreaderAuthors,
        koreaderLastOpen: schema.koreaderBookHashLinks.koreaderLastOpen,
        positionCompatible: compatibleProgressHash(schema.koreaderBookHashLinks.hash),
        createdAt: schema.koreaderBookHashLinks.createdAt,
        updatedAt: schema.koreaderBookHashLinks.updatedAt,
      })
      .from(schema.koreaderBookHashLinks)
      .innerJoin(schema.bookFiles, eq(schema.bookFiles.id, schema.koreaderBookHashLinks.bookFileId))
      .innerJoin(schema.books, eq(schema.books.id, schema.bookFiles.bookId))
      .leftJoin(schema.bookMetadata, eq(schema.bookMetadata.bookId, schema.books.id))
      .where(and(eq(schema.koreaderBookHashLinks.userId, userId), libraryFilter))
      .orderBy(desc(schema.koreaderBookHashLinks.updatedAt))
      .limit(limit);

    const bookIds = [...new Set(rows.map((row) => row.bookId))];
    const authorRows =
      bookIds.length > 0
        ? await this.db
            .select({ bookId: schema.bookAuthors.bookId, name: schema.authors.name })
            .from(schema.bookAuthors)
            .innerJoin(schema.authors, eq(schema.authors.id, schema.bookAuthors.authorId))
            .where(inArray(schema.bookAuthors.bookId, bookIds))
            .orderBy(schema.bookAuthors.displayOrder)
        : [];

    const authorsByBook = new Map<number, string[]>();
    for (const row of authorRows) {
      const list = authorsByBook.get(row.bookId) ?? [];
      list.push(row.name);
      authorsByBook.set(row.bookId, list);
    }

    return rows.map((row) => ({ ...row, bookAuthors: authorsByBook.get(row.bookId) ?? [] }));
  }

  /**
   * Present books in the given libraries whose lowercased title is one of `titleKeys`, at most
   * `perTitleLimit` per title (lowest ids first), with their primary file and authors. Pass
   * `contentFilters` for a non-superuser so hidden books are never offered.
   */
  async findBooksByTitleKeys(
    titleKeys: string[],
    accessibleLibraryIds: number[] | null,
    contentFilters: ContentFilterRules | null,
    perTitleLimit: number,
  ) {
    if (titleKeys.length === 0) return [];
    if (accessibleLibraryIds !== null && accessibleLibraryIds.length === 0) return [];

    const titleKey = sql<string>`lower(${schema.bookMetadata.title})`;
    const ranked = this.db
      .select({
        bookId: sql<number>`${schema.books.id}`.as('ranked_book_id'),
        titleKey: sql<string>`lower(${schema.bookMetadata.title})`.as('ranked_title_key'),
        rank: sql<number>`row_number() over (partition by lower(${schema.bookMetadata.title}) order by ${schema.books.id})`.as('ranked_rank'),
      })
      .from(schema.bookMetadata)
      .innerJoin(schema.books, eq(schema.books.id, schema.bookMetadata.bookId))
      .where(
        and(
          inArray(titleKey, titleKeys),
          eq(schema.books.status, 'present'),
          accessibleLibraryIds ? inArray(schema.books.libraryId, accessibleLibraryIds) : undefined,
          ...(contentFilters ? buildContentFilterClauses(contentFilters, this.db) : []),
        ),
      )
      .as('ranked');

    const rows = await this.db
      .select({
        bookId: ranked.bookId,
        titleKey: ranked.titleKey,
        title: schema.bookMetadata.title,
        subtitle: schema.bookMetadata.subtitle,
        language: schema.bookMetadata.language,
        publishedYear: schema.bookMetadata.publishedYear,
        format: schema.bookFiles.format,
        role: schema.bookFiles.role,
        libraryName: schema.libraries.name,
      })
      .from(ranked)
      .innerJoin(schema.books, eq(schema.books.id, ranked.bookId))
      .innerJoin(schema.bookMetadata, eq(schema.bookMetadata.bookId, schema.books.id))
      .innerJoin(schema.bookFiles, eq(schema.bookFiles.id, schema.books.primaryFileId))
      .innerJoin(schema.libraries, eq(schema.libraries.id, schema.books.libraryId))
      .where(lte(ranked.rank, perTitleLimit))
      .orderBy(asc(ranked.bookId));

    const authorsByBook = new Map<number, string[]>();
    for (const ids of chunk(
      rows.map((row) => row.bookId),
      BATCH_QUERY_SIZE,
    )) {
      const authorRows = await this.db
        .select({ bookId: schema.bookAuthors.bookId, name: schema.authors.name })
        .from(schema.bookAuthors)
        .innerJoin(schema.authors, eq(schema.authors.id, schema.bookAuthors.authorId))
        .where(inArray(schema.bookAuthors.bookId, ids))
        .orderBy(schema.bookAuthors.bookId, schema.bookAuthors.displayOrder);
      for (const row of authorRows) {
        const list = authorsByBook.get(row.bookId) ?? [];
        list.push(row.name);
        authorsByBook.set(row.bookId, list);
      }
    }

    return rows.map((row) => ({ ...row, authors: authorsByBook.get(row.bookId) ?? [] }));
  }

  async upsertBookHashLink(userId: number, hash: string, bookFileId: number, metadata: KoreaderHashLinkMetadata = {}) {
    const now = new Date();
    await this.db
      .insert(schema.koreaderBookHashLinks)
      .values({
        userId,
        hash,
        bookFileId,
        koreaderTitle: metadata.title?.trim() || null,
        koreaderAuthors: metadata.authors?.trim() || null,
        koreaderLastOpen: metadata.lastOpen ?? null,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [schema.koreaderBookHashLinks.userId, schema.koreaderBookHashLinks.hash],
        set: {
          bookFileId,
          koreaderTitle: sql`coalesce(excluded.koreader_title, ${schema.koreaderBookHashLinks.koreaderTitle})`,
          koreaderAuthors: sql`coalesce(excluded.koreader_authors, ${schema.koreaderBookHashLinks.koreaderAuthors})`,
          koreaderLastOpen: sql`
            case
              when excluded.koreader_last_open is null then ${schema.koreaderBookHashLinks.koreaderLastOpen}
              when ${schema.koreaderBookHashLinks.koreaderLastOpen} is null then excluded.koreader_last_open
              else greatest(excluded.koreader_last_open, ${schema.koreaderBookHashLinks.koreaderLastOpen})
            end
          `,
          updatedAt: now,
        },
      });
  }

  async createBookHashLinkIfAbsent(userId: number, hash: string, bookFileId: number, metadata: KoreaderHashLinkMetadata = {}): Promise<void> {
    await this.db.execute(sql`
      insert into ${schema.koreaderBookHashLinks}
        (user_id, hash, book_file_id, koreader_title, koreader_authors, koreader_last_open)
      select ${userId}, ${hash}, ${bookFileId}, ${metadata.title?.trim() || null},
        ${metadata.authors?.trim() || null}, ${metadata.lastOpen ?? null}
      where not exists (
        select 1 from ${schema.koreaderUnmatchedBooks}
        where user_id = ${userId} and hash = ${hash} and manual_link_requested = true
      )
      on conflict (user_id, hash) do nothing
    `);
  }

  async getBookHashLink(userId: number, hash: string): Promise<{ bookFileId: number } | null> {
    const [row] = await this.db
      .select({ bookFileId: schema.koreaderBookHashLinks.bookFileId })
      .from(schema.koreaderBookHashLinks)
      .where(and(eq(schema.koreaderBookHashLinks.userId, userId), eq(schema.koreaderBookHashLinks.hash, hash)))
      .limit(1);
    return row ?? null;
  }

  async unlinkBookHashLink(userId: number, hash: string) {
    const result = await this.db.execute<Pick<typeof schema.koreaderUnmatchedBooks.$inferSelect, 'hash'>>(sql`
      with deleted as (
        delete from ${schema.koreaderBookHashLinks}
        where user_id = ${userId} and hash = ${hash}
        returning *
      )
      insert into ${schema.koreaderUnmatchedBooks}
        (user_id, hash, title, authors, last_open, source, metadata_ambiguous, manual_link_requested)
      select user_id, hash, koreader_title, koreader_authors, koreader_last_open, 'file', false, true
      from deleted
      on conflict (user_id, hash) do update set
        title = coalesce(excluded.title, koreader_unmatched_books.title),
        authors = coalesce(excluded.authors, koreader_unmatched_books.authors),
        last_open = coalesce(excluded.last_open, koreader_unmatched_books.last_open),
        source = 'file', metadata_ambiguous = false, manual_link_requested = true, last_seen_at = now()
      returning hash
    `);
    return result.rows[0] ?? null;
  }

  async upsertDeviceProgress(data: DeviceProgressUpsert, updatedAt = new Date()) {
    await this.db
      .insert(schema.koreaderDeviceProgress)
      .values({
        bookFileId: data.bookFileId,
        userId: data.userId,
        device: data.device,
        deviceId: data.deviceId,
        percentage: data.percentage,
        progress: data.progress,
        chapterIndex: data.chapterIndex,
        syncTimestamp: data.syncTimestamp,
        orphaned: false,
        orphanedHash: null,
        updatedAt,
      })
      .onConflictDoUpdate({
        target: [
          schema.koreaderDeviceProgress.bookFileId,
          schema.koreaderDeviceProgress.userId,
          schema.koreaderDeviceProgress.device,
          schema.koreaderDeviceProgress.deviceId,
        ],
        targetWhere: eq(schema.koreaderDeviceProgress.orphaned, false),
        set: {
          percentage: data.percentage,
          progress: data.progress,
          chapterIndex: data.chapterIndex,
          syncTimestamp: data.syncTimestamp,
          updatedAt,
        },
      });
  }

  /**
   * Entries must already be deduplicated by book file: the partial unique index makes
   * Postgres reject an ON CONFLICT DO UPDATE that would touch the same row twice.
   */
  async upsertDeviceProgressMany(entries: DeviceProgressUpsert[], updatedAt = new Date()) {
    for (const batch of chunk(entries, BATCH_QUERY_SIZE)) {
      await this.db
        .insert(schema.koreaderDeviceProgress)
        .values(
          batch.map((entry) => ({
            bookFileId: entry.bookFileId,
            userId: entry.userId,
            device: entry.device,
            deviceId: entry.deviceId,
            percentage: entry.percentage,
            progress: entry.progress,
            chapterIndex: entry.chapterIndex,
            syncTimestamp: entry.syncTimestamp,
            orphaned: false,
            orphanedHash: null,
            updatedAt,
          })),
        )
        .onConflictDoUpdate({
          target: [
            schema.koreaderDeviceProgress.bookFileId,
            schema.koreaderDeviceProgress.userId,
            schema.koreaderDeviceProgress.device,
            schema.koreaderDeviceProgress.deviceId,
          ],
          targetWhere: eq(schema.koreaderDeviceProgress.orphaned, false),
          set: {
            percentage: sql`excluded.percentage`,
            progress: sql`excluded.progress`,
            chapterIndex: sql`excluded.chapter_index`,
            syncTimestamp: sql`excluded.sync_timestamp`,
            updatedAt: sql`excluded.updated_at`,
          },
        });
    }
  }

  async getLatestDeviceProgress(bookFileId: number, userId: number) {
    const [row] = await this.db
      .select()
      .from(schema.koreaderDeviceProgress)
      .where(
        and(
          eq(schema.koreaderDeviceProgress.bookFileId, bookFileId),
          eq(schema.koreaderDeviceProgress.userId, userId),
          eq(schema.koreaderDeviceProgress.orphaned, false),
        ),
      )
      .orderBy(desc(schema.koreaderDeviceProgress.updatedAt))
      .limit(1);
    return row ?? null;
  }

  async getReadingProgress(bookFileId: number, userId: number) {
    const [row] = await this.db
      .select()
      .from(schema.readingProgress)
      .where(and(eq(schema.readingProgress.bookFileId, bookFileId), eq(schema.readingProgress.userId, userId)))
      .limit(1);
    return row ?? null;
  }

  async upsertReadingProgress(entry: ReadingProgressUpsert): Promise<boolean> {
    const {
      bookFileId,
      userId,
      percentage,
      cfi = null,
      xpointer = null,
      pageNumber = null,
      receivedAt = new Date(),
      readAt = receivedAt,
      lastReadAt = readAt,
    } = entry;

    const rows = await this.db
      .insert(schema.readingProgress)
      // Give the first shared row the device row's time so the device owns a tied pull.
      .values({
        bookFileId,
        userId,
        percentage,
        cfi,
        pageNumber,
        koreaderProgress: xpointer,
        savedFrom: KOREADER_CLIENT_LABEL,
        updatedAt: receivedAt,
        textUpdatedAt: readAt,
        lastReadAt,
      })
      .onConflictDoUpdate({
        target: [schema.readingProgress.bookFileId, schema.readingProgress.userId],
        // XPointer conversion can outlast a newer save. Check again against the locked row.
        setWhere: sql`greatest(${schema.readingProgress.updatedAt}, ${schema.readingProgress.textUpdatedAt}) <= ${receivedAt.toISOString()}::timestamptz`,
        // Deliberately do NOT update updatedAt here. reading_progress.updatedAt must only
        // change when the web reader writes it, so getProgress can use it as an accurate
        // "last web-reader sync time" for comparison against koreader_device_progress.updatedAt.
        // Exactly one of cfi and pageNumber carries the position, chosen by the book file's
        // format: cfi is the server-side conversion of KOReader's XPointer for reflowable
        // documents, pageNumber the page KOReader reports for paged ones. Both are written on
        // every sync so stale web locator fields are never kept, or clients may resume at an
        // older location. Kobo location fields clear because the position no longer matches the
        // device's bookmark; the Kobo pull path recomputes a precise Location from the cfi.
        set: {
          percentage,
          cfi,
          pageNumber,
          koreaderProgress: xpointer,
          koboLocationSource: null,
          koboLocationType: null,
          koboLocationValue: null,
          koboContentSourceProgressPercent: null,
          savedFrom: KOREADER_CLIENT_LABEL,
          textUpdatedAt: readAt,
          updatedAt: sql`"reading_progress"."updated_at"`,
          // The device's reading time, not the write's: a sweep pushes a whole shelf at once and
          // an offline book arrives on reconnection, so the write's own time ranked them all as
          // just read. Held to the stored value so an older push never sinks a newer read elsewhere.
          lastReadAt: sql`greatest("reading_progress"."last_read_at", ${lastReadAt.toISOString()}::timestamptz)`,
        },
      })
      .returning({ bookFileId: schema.readingProgress.bookFileId });
    return rows.length > 0;
  }

  async getAllDeviceProgress(bookFileId: number, userId: number) {
    return this.db
      .select()
      .from(schema.koreaderDeviceProgress)
      .where(
        and(
          eq(schema.koreaderDeviceProgress.bookFileId, bookFileId),
          eq(schema.koreaderDeviceProgress.userId, userId),
          eq(schema.koreaderDeviceProgress.orphaned, false),
        ),
      )
      .orderBy(desc(schema.koreaderDeviceProgress.updatedAt));
  }

  /** Device rows for many files at once, newest first within each file. */
  async getDeviceProgressForFiles(bookFileIds: number[], userId: number) {
    const byFile = new Map<
      number,
      { device: string; deviceId: string; percentage: number | null; syncTimestamp: number | null; updatedAt: Date }[]
    >();
    for (const batch of chunk([...new Set(bookFileIds)], BATCH_QUERY_SIZE)) {
      const rows = await this.db
        .select({
          bookFileId: schema.koreaderDeviceProgress.bookFileId,
          device: schema.koreaderDeviceProgress.device,
          deviceId: schema.koreaderDeviceProgress.deviceId,
          percentage: schema.koreaderDeviceProgress.percentage,
          syncTimestamp: schema.koreaderDeviceProgress.syncTimestamp,
          updatedAt: schema.koreaderDeviceProgress.updatedAt,
        })
        .from(schema.koreaderDeviceProgress)
        .where(
          and(
            inArray(schema.koreaderDeviceProgress.bookFileId, batch),
            eq(schema.koreaderDeviceProgress.userId, userId),
            eq(schema.koreaderDeviceProgress.orphaned, false),
          ),
        )
        .orderBy(desc(schema.koreaderDeviceProgress.updatedAt));
      for (const row of rows) {
        if (row.bookFileId == null) continue;
        const existing = byFile.get(row.bookFileId);
        const entry = {
          device: row.device,
          deviceId: row.deviceId,
          percentage: row.percentage,
          syncTimestamp: row.syncTimestamp,
          updatedAt: row.updatedAt,
        };
        if (existing) existing.push(entry);
        else byFile.set(row.bookFileId, [entry]);
      }
    }
    return byFile;
  }

  async getReadingProgressUpdatedAtForFiles(bookFileIds: number[], userId: number) {
    const byFile = new Map<number, Date>();
    for (const batch of chunk([...new Set(bookFileIds)], BATCH_QUERY_SIZE)) {
      const rows = await this.db
        .select({ bookFileId: schema.readingProgress.bookFileId, updatedAt: schema.readingProgress.updatedAt })
        .from(schema.readingProgress)
        .where(and(inArray(schema.readingProgress.bookFileId, batch), eq(schema.readingProgress.userId, userId)));
      for (const row of rows) {
        if (row.updatedAt) byFile.set(row.bookFileId, row.updatedAt);
      }
    }
    return byFile;
  }

  /**
   * The live reset marker for a file, or null when none is outstanding. A live marker means
   * the user cleared this file's position server-side and no device has been told yet, so it
   * outranks every stored position regardless of timestamps: a device that pushed after the
   * reset carries a fresh push clock but a pre-reset position, and the two are
   * indistinguishable on the wire.
   */
  async getProgressReset(bookFileId: number, userId: number) {
    const [row] = await this.db
      .select({ resetAt: schema.koreaderProgressResets.resetAt })
      .from(schema.koreaderProgressResets)
      .where(and(eq(schema.koreaderProgressResets.bookFileId, bookFileId), eq(schema.koreaderProgressResets.userId, userId)))
      .limit(1);
    return row?.resetAt ?? null;
  }

  async getProgressResetsForFiles(bookFileIds: number[], userId: number) {
    const byFile = new Map<number, Date>();
    for (const batch of chunk([...new Set(bookFileIds)], BATCH_QUERY_SIZE)) {
      const rows = await this.db
        .select({ bookFileId: schema.koreaderProgressResets.bookFileId, resetAt: schema.koreaderProgressResets.resetAt })
        .from(schema.koreaderProgressResets)
        .where(and(inArray(schema.koreaderProgressResets.bookFileId, batch), eq(schema.koreaderProgressResets.userId, userId)));
      for (const row of rows) byFile.set(row.bookFileId, row.resetAt);
    }
    return byFile;
  }

  /**
   * The file a book's KOReader progress hangs off, in the shape the shared-progress path needs:
   * the copy this user's devices synced most recently, or the primary file when none has. A
   * device syncs whichever copy it was given, and a Storyteller read-along EPUB becomes the
   * primary while devices usually hold the original beside it. The book page reports one file's
   * devices and holds, and the release action resolves through this same query, so it acts on
   * the file the page showed rather than whichever one a marker happens to be found on first.
   */
  async findProgressBookFileByBookId(bookId: number, userId: number, accessibleLibraryIds: number[] | null) {
    if (accessibleLibraryIds !== null && accessibleLibraryIds.length === 0) return null;
    const lastDeviceSyncAt = sql`(
      select max(${schema.koreaderDeviceProgress.updatedAt})
      from ${schema.koreaderDeviceProgress}
      where ${schema.koreaderDeviceProgress.bookFileId} = ${schema.bookFiles.id}
        and ${schema.koreaderDeviceProgress.userId} = ${userId}
        and ${schema.koreaderDeviceProgress.orphaned} = false
    )`;
    const [row] = await this.db
      .select({
        id: schema.bookFiles.id,
        bookId: schema.bookFiles.bookId,
        libraryId: schema.books.libraryId,
        format: schema.bookFiles.format,
      })
      .from(schema.bookFiles)
      .innerJoin(schema.books, eq(schema.books.id, schema.bookFiles.bookId))
      .where(
        and(
          eq(schema.books.id, bookId),
          or(eq(schema.books.primaryFileId, schema.bookFiles.id), sql`${lastDeviceSyncAt} is not null`),
          // Scoped the same way every other entry point into this module is. A device progress
          // row outlives the library grant that created it, so ownership of the row is not
          // ownership of the book, and this path writes.
          accessibleLibraryIds === null ? undefined : inArray(schema.books.libraryId, accessibleLibraryIds),
        ),
      )
      .orderBy(sql`${lastDeviceSyncAt} desc nulls last`, asc(schema.bookFiles.id))
      .limit(1);
    return row ?? null;
  }

  async getDeviceProgressForDevice(bookFileId: number, userId: number, deviceId: string) {
    const [row] = await this.db
      .select()
      .from(schema.koreaderDeviceProgress)
      .where(
        and(
          eq(schema.koreaderDeviceProgress.bookFileId, bookFileId),
          eq(schema.koreaderDeviceProgress.userId, userId),
          eq(schema.koreaderDeviceProgress.deviceId, deviceId),
          eq(schema.koreaderDeviceProgress.orphaned, false),
        ),
      )
      .limit(1);
    return row ?? null;
  }

  /** Device ids that have taken the outstanding reset for this file. */
  async getConvergedResetDeviceIds(bookFileId: number, userId: number) {
    const rows = await this.db
      .select({ deviceId: schema.koreaderProgressResetDevices.deviceId })
      .from(schema.koreaderProgressResetDevices)
      .where(and(eq(schema.koreaderProgressResetDevices.bookFileId, bookFileId), eq(schema.koreaderProgressResetDevices.userId, userId)));
    return new Set(rows.map((row) => row.deviceId));
  }

  async getConvergedResetDeviceIdsForFiles(bookFileIds: number[], userId: number) {
    const byFile = new Map<number, Set<string>>();
    for (const batch of chunk([...new Set(bookFileIds)], BATCH_QUERY_SIZE)) {
      const rows = await this.db
        .select({ bookFileId: schema.koreaderProgressResetDevices.bookFileId, deviceId: schema.koreaderProgressResetDevices.deviceId })
        .from(schema.koreaderProgressResetDevices)
        .where(and(inArray(schema.koreaderProgressResetDevices.bookFileId, batch), eq(schema.koreaderProgressResetDevices.userId, userId)));
      for (const row of rows) {
        const existing = byFile.get(row.bookFileId);
        if (existing) existing.add(row.deviceId);
        else byFile.set(row.bookFileId, new Set([row.deviceId]));
      }
    }
    return byFile;
  }

  /**
   * Records that a device has landed on the reset position. Deliberately per-device and not a
   * retirement of the marker: another device may still be holding a pre-reset position, and it
   * has to keep being held until it takes the reset itself.
   */
  async recordResetConvergence(bookFileId: number, userId: number, deviceId: string) {
    await this.db.insert(schema.koreaderProgressResetDevices).values({ userId, bookFileId, deviceId }).onConflictDoNothing();
  }

  /** Retires a marker whose outcome is settled for every device, cascading the per-device rows. */
  async clearProgressReset(bookFileId: number, userId: number) {
    await this.db
      .delete(schema.koreaderProgressResets)
      .where(and(eq(schema.koreaderProgressResets.bookFileId, bookFileId), eq(schema.koreaderProgressResets.userId, userId)));
  }

  async getDevicesList(userId: number) {
    const result = await this.db.execute<{
      device: string;
      device_id: string;
      last_sync_at: Date;
      last_book_title: string | null;
      retired_at: Date | null;
    }>(sql`
      SELECT sub.device, sub.device_id, sub.last_sync_at, sub.last_book_title, r.retired_at
      FROM (
        SELECT DISTINCT ON (d.device, d.device_id)
          d.device,
          d.device_id,
          d.updated_at AS last_sync_at,
          bm.title AS last_book_title
        FROM koreader_device_progress d
        LEFT JOIN book_files bf ON bf.id = d.book_file_id
        LEFT JOIN book_metadata bm ON bm.book_id = bf.book_id
        WHERE d.user_id = ${userId} AND d.orphaned = false
        ORDER BY d.device, d.device_id, d.updated_at DESC
      ) sub
      LEFT JOIN koreader_device_retirements r ON r.user_id = ${userId} AND r.device_id = sub.device_id
      ORDER BY sub.last_sync_at DESC
    `);

    return result.rows.map((r) => ({
      device: r.device,
      deviceId: r.device_id,
      lastSyncAt: new Date(r.last_sync_at),
      lastBookTitle: r.last_book_title ?? null,
      retiredAt: r.retired_at ? new Date(r.retired_at) : null,
    }));
  }

  async listRetiredDeviceIds(userId: number): Promise<Map<string, Date>> {
    const rows = await this.db
      .select({ deviceId: schema.koreaderDeviceRetirements.deviceId, retiredAt: schema.koreaderDeviceRetirements.retiredAt })
      .from(schema.koreaderDeviceRetirements)
      .where(eq(schema.koreaderDeviceRetirements.userId, userId));
    return new Map(rows.map((row) => [row.deviceId, row.retiredAt]));
  }

  /** True when any device-keyed table still knows this device, which is what makes it listable. */
  async deviceExists(userId: number, deviceId: string): Promise<boolean> {
    const result = await this.db.execute<{ device_exists: boolean }>(sql`
      SELECT
        EXISTS (SELECT 1 FROM koreader_device_progress WHERE user_id = ${userId} AND device_id = ${deviceId})
        OR EXISTS (SELECT 1 FROM koreader_device_sweeps WHERE user_id = ${userId} AND device_id = ${deviceId})
        OR EXISTS (SELECT 1 FROM koreader_device_settings WHERE user_id = ${userId} AND device_id = ${deviceId})
        AS device_exists
    `);
    return result.rows[0]?.device_exists === true;
  }

  async retireDevice(userId: number, deviceId: string): Promise<void> {
    await this.db
      .insert(schema.koreaderDeviceRetirements)
      .values({ userId, deviceId })
      .onConflictDoNothing({
        target: [schema.koreaderDeviceRetirements.userId, schema.koreaderDeviceRetirements.deviceId],
      });
  }

  async restoreDevice(userId: number, deviceId: string): Promise<void> {
    await this.db
      .delete(schema.koreaderDeviceRetirements)
      .where(and(eq(schema.koreaderDeviceRetirements.userId, userId), eq(schema.koreaderDeviceRetirements.deviceId, deviceId)));
  }

  /** Names for the given devices, or for every named device of the user when none are given. */
  async getDeviceNames(userId: number, deviceIds?: readonly string[]): Promise<Map<string, string>> {
    if (deviceIds && deviceIds.length === 0) return new Map();
    const rows = await this.db
      .select({ deviceId: schema.koreaderDeviceNames.deviceId, name: schema.koreaderDeviceNames.name })
      .from(schema.koreaderDeviceNames)
      .where(
        and(
          eq(schema.koreaderDeviceNames.userId, userId),
          deviceIds ? inArray(schema.koreaderDeviceNames.deviceId, [...new Set(deviceIds)]) : undefined,
        ),
      );
    return new Map(rows.map((row) => [row.deviceId, row.name]));
  }

  async setDeviceName(userId: number, deviceId: string, name: string): Promise<void> {
    await this.db
      .insert(schema.koreaderDeviceNames)
      .values({ userId, deviceId, name })
      .onConflictDoUpdate({
        target: [schema.koreaderDeviceNames.userId, schema.koreaderDeviceNames.deviceId],
        set: { name, updatedAt: new Date() },
      });
  }

  async clearDeviceName(userId: number, deviceId: string): Promise<void> {
    await this.db
      .delete(schema.koreaderDeviceNames)
      .where(and(eq(schema.koreaderDeviceNames.userId, userId), eq(schema.koreaderDeviceNames.deviceId, deviceId)));
  }

  async getKoreaderUserDefaultPattern(userId: number): Promise<string | null> {
    const row = await this.db.query.koreaderUserSettings.findFirst({
      where: eq(schema.koreaderUserSettings.userId, userId),
    });
    return row?.defaultFileNamingPattern ?? null;
  }

  async setKoreaderUserDefaultPattern(userId: number, pattern: string): Promise<void> {
    await this.db
      .insert(schema.koreaderUserSettings)
      .values({ userId, defaultFileNamingPattern: pattern })
      .onConflictDoUpdate({
        target: schema.koreaderUserSettings.userId,
        set: { defaultFileNamingPattern: pattern, updatedAt: new Date() },
      });
  }

  async getDeviceFileNamingPatterns(userId: number) {
    return this.db
      .select({
        deviceId: schema.koreaderDeviceSettings.deviceId,
        fileNamingPattern: schema.koreaderDeviceSettings.fileNamingPattern,
        seriesFileNamingPattern: schema.koreaderDeviceSettings.seriesFileNamingPattern,
        standaloneFileNamingPattern: schema.koreaderDeviceSettings.standaloneFileNamingPattern,
      })
      .from(schema.koreaderDeviceSettings)
      .where(eq(schema.koreaderDeviceSettings.userId, userId));
  }

  async getDeviceFileNamingPattern(userId: number, deviceId: string) {
    return (
      (await this.db.query.koreaderDeviceSettings.findFirst({
        where: and(eq(schema.koreaderDeviceSettings.userId, userId), eq(schema.koreaderDeviceSettings.deviceId, deviceId)),
      })) ?? null
    );
  }

  async setDeviceFileNamingPattern(
    userId: number,
    deviceId: string,
    config: { fileNamingPattern: string; seriesFileNamingPattern: string; standaloneFileNamingPattern: string },
  ): Promise<void> {
    await this.db
      .insert(schema.koreaderDeviceSettings)
      .values({ userId, deviceId, ...config })
      .onConflictDoUpdate({
        target: [schema.koreaderDeviceSettings.userId, schema.koreaderDeviceSettings.deviceId],
        set: { ...config, updatedAt: new Date() },
      });
  }

  async clearDeviceFileNamingPattern(userId: number, deviceId: string): Promise<void> {
    await this.db
      .delete(schema.koreaderDeviceSettings)
      .where(and(eq(schema.koreaderDeviceSettings.userId, userId), eq(schema.koreaderDeviceSettings.deviceId, deviceId)));
  }

  async removeDevice(userId: number, deviceId: string): Promise<number> {
    const renditionIds = renditionIdsForDevice(userId, deviceId);
    return this.db.transaction(async (tx) => {
      const [
        deletedProgress,
        deletedSweep,
        deletedPageStats,
        deletedUnmatchedDeviceLinks,
        deletedDeviceSettings,
        deletedAnnotationSyncState,
        deletedBookmarkLinks,
      ] = await Promise.all([
        tx
          .delete(schema.koreaderDeviceProgress)
          .where(and(eq(schema.koreaderDeviceProgress.userId, userId), eq(schema.koreaderDeviceProgress.deviceId, deviceId)))
          .returning({ id: schema.koreaderDeviceProgress.id }),
        tx
          .delete(schema.koreaderDeviceSweeps)
          .where(and(eq(schema.koreaderDeviceSweeps.userId, userId), eq(schema.koreaderDeviceSweeps.deviceId, deviceId)))
          .returning({ deviceId: schema.koreaderDeviceSweeps.deviceId }),
        tx
          .delete(schema.koreaderPageStats)
          .where(and(eq(schema.koreaderPageStats.userId, userId), eq(schema.koreaderPageStats.deviceId, deviceId)))
          .returning({ id: schema.koreaderPageStats.id }),
        tx
          .delete(schema.koreaderUnmatchedBookDevices)
          .where(and(eq(schema.koreaderUnmatchedBookDevices.userId, userId), eq(schema.koreaderUnmatchedBookDevices.deviceId, deviceId)))
          .returning({ hash: schema.koreaderUnmatchedBookDevices.hash }),
        tx
          .delete(schema.koreaderDeviceSettings)
          .where(and(eq(schema.koreaderDeviceSettings.userId, userId), eq(schema.koreaderDeviceSettings.deviceId, deviceId)))
          .returning({ deviceId: schema.koreaderDeviceSettings.deviceId }),
        tx
          .delete(schema.annotationSyncState)
          .where(
            and(
              eq(schema.annotationSyncState.userId, userId),
              eq(schema.annotationSyncState.source, 'koreader'),
              or(eq(schema.annotationSyncState.deviceId, deviceId), inArray(schema.annotationSyncState.deviceId, renditionIds)),
            ),
          )
          .returning({ id: schema.annotationSyncState.id }),
        tx
          .delete(schema.koreaderBookmarkLinks)
          .where(and(eq(schema.koreaderBookmarkLinks.userId, userId), inArray(schema.koreaderBookmarkLinks.deviceId, renditionIds)))
          .returning({ id: schema.koreaderBookmarkLinks.id }),
      ]);

      await tx
        .delete(schema.koreaderDeviceDeliverySettings)
        .where(and(eq(schema.koreaderDeviceDeliverySettings.userId, userId), eq(schema.koreaderDeviceDeliverySettings.deviceId, deviceId)));

      // Not counted towards the deleted-row total: a marker or a name on its own never made the device listable.
      await tx
        .delete(schema.koreaderDeviceRetirements)
        .where(and(eq(schema.koreaderDeviceRetirements.userId, userId), eq(schema.koreaderDeviceRetirements.deviceId, deviceId)));
      await tx
        .delete(schema.koreaderDeviceNames)
        .where(and(eq(schema.koreaderDeviceNames.userId, userId), eq(schema.koreaderDeviceNames.deviceId, deviceId)));

      // Only drop unmatched-book rows this device orphaned - a hash still reported by another
      // device must stay visible until that device is removed (or the hash is matched/linked).
      const affectedHashes = [...new Set(deletedUnmatchedDeviceLinks.map((row) => row.hash))];
      let deletedUnmatchedBooks: { hash: string }[] = [];
      if (affectedHashes.length > 0) {
        deletedUnmatchedBooks = await tx
          .delete(schema.koreaderUnmatchedBooks)
          .where(
            and(
              eq(schema.koreaderUnmatchedBooks.userId, userId),
              inArray(schema.koreaderUnmatchedBooks.hash, affectedHashes),
              notExists(
                tx
                  .select({ one: sql`1` })
                  .from(schema.koreaderUnmatchedBookDevices)
                  .where(
                    and(
                      eq(schema.koreaderUnmatchedBookDevices.userId, userId),
                      eq(schema.koreaderUnmatchedBookDevices.hash, schema.koreaderUnmatchedBooks.hash),
                    ),
                  ),
              ),
            ),
          )
          .returning({ hash: schema.koreaderUnmatchedBooks.hash });
      }

      return (
        deletedProgress.length +
        deletedSweep.length +
        deletedPageStats.length +
        deletedUnmatchedDeviceLinks.length +
        deletedDeviceSettings.length +
        deletedAnnotationSyncState.length +
        deletedBookmarkLinks.length +
        deletedUnmatchedBooks.length
      );
    });
  }

  async getTotalSyncedBooks(userId: number): Promise<number> {
    const [result] = await this.db
      .select({ count: sql<number>`count(distinct ${schema.books.id})` })
      .from(schema.koreaderDeviceProgress)
      .innerJoin(schema.bookFiles, eq(schema.bookFiles.id, schema.koreaderDeviceProgress.bookFileId))
      .innerJoin(schema.books, eq(schema.books.id, schema.bookFiles.bookId))
      .where(and(eq(schema.koreaderDeviceProgress.userId, userId), eq(schema.koreaderDeviceProgress.orphaned, false)));
    return Number(result?.count ?? 0);
  }

  async findChapterExtractionFile(bookFileId: number) {
    const [file] = await this.db
      .select({ absolutePath: schema.bookFiles.absolutePath, format: schema.bookFiles.format })
      .from(schema.bookFiles)
      .where(eq(schema.bookFiles.id, bookFileId))
      .limit(1);
    return file;
  }

  async getChapters(bookFileId: number, minExtractorVersion?: number) {
    return this.db
      .select({ chapterIndex: schema.bookFileChapters.chapterIndex, href: schema.bookFileChapters.href, title: schema.bookFileChapters.title })
      .from(schema.bookFileChapters)
      .where(
        and(
          eq(schema.bookFileChapters.bookFileId, bookFileId),
          minExtractorVersion == null ? undefined : gte(schema.bookFileChapters.extractorVersion, minExtractorVersion),
        ),
      )
      .orderBy(schema.bookFileChapters.chapterIndex);
  }

  async replaceExtractedChapters(
    bookFileId: number,
    absolutePath: string,
    extractorVersion: number,
    chapters: Pick<typeof schema.bookFileChapters.$inferInsert, 'chapterIndex' | 'href' | 'title'>[],
  ): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const [file] = await tx
        .select({ absolutePath: schema.bookFiles.absolutePath, format: schema.bookFiles.format })
        .from(schema.bookFiles)
        .where(eq(schema.bookFiles.id, bookFileId))
        .for('update');
      if (file?.absolutePath !== absolutePath || file.format !== 'epub') return false;

      const [current] = await tx
        .select({ index: schema.bookFileChapters.chapterIndex })
        .from(schema.bookFileChapters)
        .where(and(eq(schema.bookFileChapters.bookFileId, bookFileId), gte(schema.bookFileChapters.extractorVersion, extractorVersion)))
        .limit(1);
      if (current) return false;

      await tx.delete(schema.bookFileChapters).where(eq(schema.bookFileChapters.bookFileId, bookFileId));
      await tx.insert(schema.bookFileChapters).values(chapters.map((chapter) => ({ ...chapter, bookFileId, extractorVersion })));
      return true;
    });
  }

  async getLastFileWriteTime(bookFileId: number): Promise<Date | null> {
    const [row] = await this.db
      .select({ writtenAt: schema.fileWriteLog.writtenAt })
      .from(schema.fileWriteLog)
      .where(eq(schema.fileWriteLog.bookFileId, bookFileId))
      .orderBy(desc(schema.fileWriteLog.writtenAt))
      .limit(1);
    return row?.writtenAt ?? null;
  }

  async getBookProgressForDashboard(bookFileId: number, userId: number) {
    const deviceProgress = await this.getAllDeviceProgress(bookFileId, userId);
    const readingProg = await this.getReadingProgress(bookFileId, userId);
    return { deviceProgress, readingProgress: readingProg };
  }

  async findBookFileIdByBookId(bookId: number): Promise<number | null> {
    const [row] = await this.db
      .select({ id: schema.bookFiles.id })
      .from(schema.bookFiles)
      .innerJoin(schema.books, eq(schema.books.id, schema.bookFiles.bookId))
      .where(and(eq(schema.books.id, bookId), eq(schema.books.primaryFileId, schema.bookFiles.id)))
      .limit(1);
    return row?.id ?? null;
  }
}

/**
 * Every rendition id this device can have exchanged under. Exchanges key their rows by
 * `exchangeDeviceId(deviceId, hash)`, a one-way digest, and nothing records which hashes a device
 * used, so the ids are rebuilt from every hash an exchange could have matched for the user's
 * KOReader-synced books (file, hash history and manual links, as `resolveBookFilesByHashes` reads
 * them). Device ids are `[A-Za-z0-9-]` and hashes hex, so the JSON text needs no escaping.
 */
function renditionIdsForDevice(userId: number, deviceId: string): SQL {
  return sql`(with synced_books as (
      select ${schema.annotations.bookId} as book_id
      from ${schema.annotationSyncState}
      inner join ${schema.annotations} on ${schema.annotations.id} = ${schema.annotationSyncState.annotationId}
      where ${schema.annotationSyncState.userId} = ${userId}
        and ${schema.annotationSyncState.source} = 'koreader'
        and ${schema.annotationSyncState.deviceId} like 'rendition:%'
      union
      select ${schema.bookmarks.bookId}
      from ${schema.koreaderBookmarkLinks}
      inner join ${schema.bookmarks} on ${schema.bookmarks.id} = ${schema.koreaderBookmarkLinks.bookmarkId}
      where ${schema.koreaderBookmarkLinks.userId} = ${userId}
    ),
    hashes as (
      select ${schema.bookFiles.fileHash} as hash
      from ${schema.bookFiles}
      where ${schema.bookFiles.bookId} in (select book_id from synced_books) and ${schema.bookFiles.fileHash} is not null
      union
      select ${schema.bookFileHashHistory.fileHash}
      from ${schema.bookFileHashHistory}
      inner join ${schema.bookFiles} on ${schema.bookFiles.id} = ${schema.bookFileHashHistory.bookFileId}
      where ${schema.bookFiles.bookId} in (select book_id from synced_books)
      union
      select ${schema.koreaderBookHashLinks.hash}
      from ${schema.koreaderBookHashLinks}
      where ${schema.koreaderBookHashLinks.userId} = ${userId}
    )
    select 'rendition:' || encode(sha256(convert_to('["' || ${deviceId}::text || '","' || lower(hash) || '"]', 'UTF8')), 'hex')
    from hashes)`;
}
