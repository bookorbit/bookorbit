import { recordBookFileHashHistory } from '../../db/book-file-hash-history';
import { Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import { NodePgDatabase } from 'drizzle-orm/node-postgres';

import type { WriteResult, WriteLogEntry } from '@bookorbit/types';
import { DB } from '../../db';
import * as schema from '../../db/schema';
import {
  authors,
  bookAuthors,
  bookFiles,
  bookCustomMetadataValues,
  bookGenres,
  bookMetadata,
  bookNarrators,
  books,
  comicMetadata,
  fileWriteLog,
  genres,
  libraries,
  narrators,
  tags,
  bookTags,
  customMetadataFields,
  customMetadataLibraryFields,
} from '../../db/schema';

type Db = NodePgDatabase<typeof schema>;

const READ_ALONG_LOOKUP_BATCH_SIZE = 1000;

@Injectable()
export class FileWriteRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  async recordChapterWriteProvenance(
    bookId: number,
    fileId: number,
    provenance: NonNullable<typeof bookFiles.$inferSelect.chapterWriteProvenance>,
  ): Promise<void> {
    await this.db
      .update(bookFiles)
      .set({ chapterWriteProvenance: provenance })
      .where(and(eq(bookFiles.bookId, bookId), eq(bookFiles.id, fileId)));
  }

  async findPrimaryFileForBook(bookId: number) {
    const [row] = await this.db
      .select({
        id: bookFiles.id,
        absolutePath: bookFiles.absolutePath,
        format: bookFiles.format,
        sizeBytes: bookFiles.sizeBytes,
        fileHash: bookFiles.fileHash,
        mediaOverlayAvailable: bookFiles.mediaOverlayAvailable,
        libraryId: books.libraryId,
        fileWriteAllFiles: libraries.fileWriteAllFiles,
      })
      .from(books)
      .innerJoin(bookFiles, eq(bookFiles.id, books.primaryFileId))
      .innerJoin(libraries, eq(libraries.id, books.libraryId))
      .where(eq(books.id, bookId))
      .limit(1);
    return row ?? null;
  }

  /** The library scope of a book that may have no primary file, which only the all-files mode can still write. */
  async findFileWriteScopeForBook(bookId: number): Promise<{ libraryId: number; fileWriteAllFiles: boolean } | null> {
    const [row] = await this.db
      .select({ libraryId: books.libraryId, fileWriteAllFiles: libraries.fileWriteAllFiles })
      .from(books)
      .innerJoin(libraries, eq(libraries.id, books.libraryId))
      .where(eq(books.id, bookId))
      .limit(1);
    return row ?? null;
  }

  async findLibraryWriteSettingsForBook(
    bookId: number,
  ): Promise<{ readOnly: boolean; fileWriteEnabled: boolean; fileRenameEnabled: boolean } | null> {
    const [row] = await this.db
      .select({
        readOnly: libraries.readOnly,
        fileWriteEnabled: libraries.fileWriteEnabled,
        fileRenameEnabled: libraries.fileRenameEnabled,
      })
      .from(books)
      .innerJoin(libraries, eq(libraries.id, books.libraryId))
      .where(eq(books.id, bookId))
      .limit(1);
    return row ?? null;
  }

  async findLibraryFileWriteConfig(libraryId: number) {
    const [row] = await this.db
      .select({
        readOnly: libraries.readOnly,
        fileWriteEnabled: libraries.fileWriteEnabled,
        fileWriteWriteCover: libraries.fileWriteWriteCover,
        fileWriteEpubEnabled: libraries.fileWriteEpubEnabled,
        fileWriteEpubMaxFileSizeMb: libraries.fileWriteEpubMaxFileSizeMb,
        fileWriteFb2Enabled: libraries.fileWriteFb2Enabled,
        fileWriteFb2MaxFileSizeMb: libraries.fileWriteFb2MaxFileSizeMb,
        fileWritePdfEnabled: libraries.fileWritePdfEnabled,
        fileWritePdfMaxFileSizeMb: libraries.fileWritePdfMaxFileSizeMb,
        fileWriteCbxEnabled: libraries.fileWriteCbxEnabled,
        fileWriteCbxMaxFileSizeMb: libraries.fileWriteCbxMaxFileSizeMb,
        fileWriteKindleEnabled: libraries.fileWriteKindleEnabled,
        fileWriteKindleMaxFileSizeMb: libraries.fileWriteKindleMaxFileSizeMb,
        fileWriteAudioEnabled: libraries.fileWriteAudioEnabled,
        fileWriteAudioMaxFileSizeMb: libraries.fileWriteAudioMaxFileSizeMb,
        fileWriteAllFiles: libraries.fileWriteAllFiles,
        fileWriteReadAlongEnabled: libraries.fileWriteReadAlongEnabled,
        fileWriteReadAlongMaxFileSizeMb: libraries.fileWriteReadAlongMaxFileSizeMb,
      })
      .from(libraries)
      .where(eq(libraries.id, libraryId))
      .limit(1);
    return row ?? null;
  }

  async findFilesForBook(bookId: number) {
    return this.db
      .select({
        id: bookFiles.id,
        absolutePath: bookFiles.absolutePath,
        format: bookFiles.format,
        sizeBytes: bookFiles.sizeBytes,
        fileHash: bookFiles.fileHash,
        role: bookFiles.role,
        sortOrder: bookFiles.sortOrder,
        mediaOverlayAvailable: bookFiles.mediaOverlayAvailable,
        libraryId: books.libraryId,
      })
      .from(bookFiles)
      .innerJoin(books, eq(books.id, bookFiles.bookId))
      .where(eq(bookFiles.bookId, bookId))
      .orderBy(asc(bookFiles.sortOrder), asc(bookFiles.id));
  }

  /** The files of books whose library has write-back switched on, for counting what a write would touch. */
  async findFilesOfWritableBooks(bookIds: readonly number[]) {
    return this.db
      .select({
        id: bookFiles.id,
        bookId: books.id,
        libraryId: books.libraryId,
        primaryFileId: books.primaryFileId,
        format: bookFiles.format,
        sizeBytes: bookFiles.sizeBytes,
        role: bookFiles.role,
        mediaOverlayAvailable: bookFiles.mediaOverlayAvailable,
      })
      .from(bookFiles)
      .innerJoin(books, eq(books.id, bookFiles.bookId))
      .innerJoin(libraries, eq(libraries.id, books.libraryId))
      .where(and(inArray(books.id, [...bookIds]), eq(libraries.fileWriteEnabled, true), eq(libraries.readOnly, false)));
  }

  /** The books among `bookIds` that hold a read-along EPUB, in the order given. Read in batches, since a selection can be a whole library. */
  async findBookIdsWithReadAlongFiles(bookIds: readonly number[]): Promise<number[]> {
    const withReadAlong = new Set<number>();
    for (let offset = 0; offset < bookIds.length; offset += READ_ALONG_LOOKUP_BATCH_SIZE) {
      const rows = await this.db
        .selectDistinct({ bookId: bookFiles.bookId })
        .from(bookFiles)
        .where(
          and(
            inArray(bookFiles.bookId, bookIds.slice(offset, offset + READ_ALONG_LOOKUP_BATCH_SIZE)),
            inArray(bookFiles.role, ['content', 'primary']),
            sql`lower(${bookFiles.format}) = 'epub'`,
            eq(bookFiles.mediaOverlayAvailable, true),
          ),
        );
      for (const row of rows) withReadAlong.add(row.bookId);
    }
    return bookIds.filter((bookId) => withReadAlong.has(bookId));
  }

  async findNonMissingPrimaryFilesByLibrary(libraryId: number) {
    return this.db
      .select({
        bookId: books.id,
        bookFileId: bookFiles.id,
        absolutePath: bookFiles.absolutePath,
        format: bookFiles.format,
        sizeBytes: bookFiles.sizeBytes,
      })
      .from(books)
      .innerJoin(bookFiles, eq(bookFiles.id, books.primaryFileId))
      .where(and(eq(books.libraryId, libraryId), ne(books.status, 'missing')))
      .orderBy(asc(books.id));
  }

  async updateFileStateAfterMetadataWrite(
    bookId: number,
    bookFileId: number,
    previousFileHash: string | null,
    fields: {
      fileHash?: string;
      mtime?: Date;
      sizeBytes?: number;
      ino?: bigint;
      mediaOverlayAvailable?: boolean;
      mediaOverlayDurationSeconds?: number | null;
      mediaOverlayCheckedAt?: Date | null;
    },
  ): Promise<void> {
    const updateFile = (db: Pick<Db, 'update'>) =>
      db
        .update(bookFiles)
        .set({ ...fields, updatedAt: new Date() })
        .where(and(eq(bookFiles.id, bookFileId), eq(bookFiles.bookId, bookId)));

    if (fields.fileHash === undefined || fields.fileHash === previousFileHash) {
      await updateFile(this.db);
      return;
    }

    // Embedding metadata rewrites the file, so its hash moves even though the book itself is
    // unchanged. Kobo reconcile reads a moved hash as new content and re-delivers the book as a
    // NewEntitlement, which makes the device discard its on-device annotations. Carrying the new
    // hash into snapshots that recorded the pre-write one keeps reconcile on the metadata-only
    // path. The device keeps the bytes it already has; it never receives the rewritten file.
    await this.db.transaction(async (tx) => {
      await updateFile(tx);
      await tx.execute(sql`
        UPDATE ${schema.koboSnapshotBooks} AS snapshot
        SET file_hash = ${fields.fileHash}
        FROM ${schema.books} AS book
        WHERE book.id = ${bookId}
          AND book.primary_file_id = ${bookFileId}
          AND snapshot.book_id = book.id
          AND snapshot.pending_delete = false
          AND snapshot.removed_by_device = false
          AND snapshot.file_hash IS NOT DISTINCT FROM ${previousFileHash}
      `);
    });
  }

  async recordHashHistory(bookFileId: number, fileHash: string, reason: string): Promise<void> {
    await recordBookFileHashHistory(this.db, bookFileId, fileHash, reason);
  }

  async loadPayload(bookId: number) {
    const [meta] = await this.db.select().from(bookMetadata).where(eq(bookMetadata.bookId, bookId)).limit(1);
    if (!meta) return null;

    const [authorRows, narratorRows, genreRows, tagRows, comicRows, customRows] = await Promise.all([
      this.db
        .select({ name: authors.name, sortName: authors.sortName })
        .from(bookAuthors)
        .innerJoin(authors, eq(authors.id, bookAuthors.authorId))
        .where(eq(bookAuthors.bookId, bookId))
        .orderBy(bookAuthors.displayOrder),
      this.db
        .select({ name: narrators.name })
        .from(bookNarrators)
        .innerJoin(narrators, eq(narrators.id, bookNarrators.narratorId))
        .where(eq(bookNarrators.bookId, bookId))
        .orderBy(bookNarrators.displayOrder),
      this.db
        .select({ name: genres.name })
        .from(bookGenres)
        .innerJoin(genres, eq(genres.id, bookGenres.genreId))
        .where(eq(bookGenres.bookId, bookId))
        .orderBy(asc(genres.name)),
      this.db
        .select({ name: tags.name })
        .from(bookTags)
        .innerJoin(tags, eq(tags.id, bookTags.tagId))
        .where(eq(bookTags.bookId, bookId))
        .orderBy(asc(tags.name)),
      this.db
        .select({
          issueNumber: comicMetadata.issueNumber,
          volumeName: comicMetadata.volumeName,
          pencillers: comicMetadata.pencillers,
          inkers: comicMetadata.inkers,
          colorists: comicMetadata.colorists,
          letterers: comicMetadata.letterers,
          coverArtists: comicMetadata.coverArtists,
          characters: comicMetadata.characters,
          teams: comicMetadata.teams,
          locations: comicMetadata.locations,
          storyArcs: comicMetadata.storyArcs,
        })
        .from(comicMetadata)
        .where(eq(comicMetadata.bookId, bookId))
        .limit(1),
      this.db
        .select({
          fieldId: customMetadataFields.id,
          key: customMetadataFields.key,
          label: customMetadataFields.label,
          type: customMetadataFields.type,
          displayOrder: customMetadataLibraryFields.displayOrder,
          valueText: bookCustomMetadataValues.valueText,
          valueNumber: bookCustomMetadataValues.valueNumber,
          valueDate: bookCustomMetadataValues.valueDate,
          valueBoolean: bookCustomMetadataValues.valueBoolean,
        })
        .from(bookCustomMetadataValues)
        .innerJoin(customMetadataFields, eq(customMetadataFields.id, bookCustomMetadataValues.fieldId))
        .innerJoin(books, eq(books.id, bookCustomMetadataValues.bookId))
        .innerJoin(
          customMetadataLibraryFields,
          and(eq(customMetadataLibraryFields.fieldId, customMetadataFields.id), eq(customMetadataLibraryFields.libraryId, books.libraryId)),
        )
        .where(and(eq(bookCustomMetadataValues.bookId, bookId), isNull(customMetadataFields.archivedAt)))
        .orderBy(asc(customMetadataLibraryFields.displayOrder), asc(customMetadataFields.label)),
    ]);
    const comic = comicRows[0] ?? null;

    return {
      title: meta.title,
      sortTitle: meta.sortTitle?.trim() || meta.title?.trim() || null,
      sortTitleSource: meta.sortTitleSource,
      subtitle: meta.subtitle,
      description: meta.description,
      publisher: meta.publisher,
      publishedDate: meta.publishedDate,
      publishedDatePrecision: meta.publishedDatePrecision,
      publishedYear: meta.publishedYear,
      language: meta.language,
      pageCount: typeof meta.pageCount === 'number' && meta.pageCount > 0 ? meta.pageCount : null,
      seriesName: meta.seriesName,
      seriesIndex: meta.seriesIndex,
      isbn10: meta.isbn10,
      isbn13: meta.isbn13,
      googleBooksId: meta.googleBooksId,
      goodreadsId: meta.goodreadsId,
      amazonId: meta.amazonId,
      hardcoverId: meta.hardcoverId,
      hardcoverEditionId: meta.hardcoverEditionId,
      openLibraryId: meta.openLibraryId,
      ranobedbId: meta.ranobedbId,
      koboId: meta.koboId,
      comicvineId: meta.comicvineId,
      lubimyczytacId: meta.lubimyczytacId,
      aladinId: meta.aladinId,
      itunesId: meta.itunesId,
      audibleId: meta.audibleId,
      librofmId: meta.librofmId,
      rating: meta.rating,
      authors: authorRows,
      narrators: narratorRows.map((n) => n.name),
      genres: genreRows.map((g) => g.name),
      tags: tagRows.map((t) => t.name),
      comicIssueNumber: comic?.issueNumber ?? null,
      comicVolumeName: comic?.volumeName ?? null,
      comicPencillers: comic?.pencillers ?? [],
      comicInkers: comic?.inkers ?? [],
      comicColorists: comic?.colorists ?? [],
      comicLetterers: comic?.letterers ?? [],
      comicCoverArtists: comic?.coverArtists ?? [],
      comicCharacters: comic?.characters ?? [],
      comicTeams: comic?.teams ?? [],
      comicLocations: comic?.locations ?? [],
      comicStoryArcs: comic?.storyArcs ?? [],
      customMetadata: customRows
        .map((row) => ({
          fieldId: row.fieldId,
          key: row.key,
          label: row.label,
          type: row.type,
          displayOrder: row.displayOrder,
          value: row.valueText ?? row.valueNumber ?? row.valueDate ?? row.valueBoolean ?? null,
        }))
        .filter((row) => row.value !== null),
    };
  }

  async insertLog(entry: {
    bookId: number;
    bookFileId: number | null;
    userId: number | null;
    format: string;
    result: WriteResult;
    triggeredBy: 'auto' | 'sync';
  }): Promise<void> {
    await this.db.insert(fileWriteLog).values({
      bookId: entry.bookId,
      bookFileId: entry.bookFileId,
      userId: entry.userId,
      format: entry.format,
      status: entry.result.status,
      fieldsWritten: entry.result.fieldsWritten,
      errorMessage: entry.result.reason ?? null,
      durationMs: entry.result.durationMs,
      triggeredBy: entry.triggeredBy,
    });
  }

  /** Which of `fields` BookOrbit has at some point written into this file. */
  async findFieldsEverWritten<TField extends string>(bookFileId: number, fields: readonly TField[]): Promise<Set<TField>> {
    if (fields.length === 0) return new Set();

    const [row] = await this.db
      .select(
        Object.fromEntries(
          fields.map((field) => [field, sql<boolean | null>`bool_or(${fileWriteLog.fieldsWritten} @> ${JSON.stringify([field])}::jsonb)`]),
        ),
      )
      .from(fileWriteLog)
      .where(and(eq(fileWriteLog.bookFileId, bookFileId), eq(fileWriteLog.status, 'success')));
    return new Set(fields.filter((field) => row?.[field] === true));
  }

  async setLastWrittenAt(bookId: number, writtenAt: Date): Promise<void> {
    await this.db.update(bookMetadata).set({ lastWrittenAt: writtenAt }).where(eq(bookMetadata.bookId, bookId));
  }

  async findWriteLog(bookId: number, limit = 20): Promise<WriteLogEntry[]> {
    const rows = await this.db.select().from(fileWriteLog).where(eq(fileWriteLog.bookId, bookId)).orderBy(desc(fileWriteLog.writtenAt)).limit(limit);

    return rows.map((r) => ({
      id: r.id,
      format: r.format,
      status: r.status,
      fieldsWritten: normalizeFieldsWritten(r.fieldsWritten),
      triggeredBy: r.triggeredBy,
      writtenAt: r.writtenAt.toISOString(),
      durationMs: r.durationMs,
      errorMessage: r.errorMessage,
    }));
  }
}

function normalizeFieldsWritten(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === 'string');
}
