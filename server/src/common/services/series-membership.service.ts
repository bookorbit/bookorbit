import { Inject, Injectable } from '@nestjs/common';
import { isComicFormat, isMagazinesRegexMetadata, type SeriesKind, type SeriesUnit, seriesUnitClass } from '@bookorbit/types';
import { and, asc, eq, exists, inArray, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { DB } from '../../db';
import * as schema from '../../db/schema';
import { bookFiles, bookMetadata, bookSeries, bookSeriesMemberships, books, libraries } from '../../db/schema';
import { refreshSeriesSortNames } from '../../db/book-sort-title';
import { carryMagazineNaming } from '../../db/magazine-naming-sql';
import { syncIssueOrderDates } from '../../db/series-order-date-sql';
import { issueNumberEndBeside } from '../utils/published-date-precision.utils';
import { SeriesIdentityService } from './series-identity.service';

type Db = NodePgDatabase<typeof schema>;
type DbTransaction = Parameters<Parameters<Db['transaction']>[0]>[0];
type SeriesMembershipExecutor = Pick<Db, 'delete' | 'execute' | 'insert' | 'select' | 'update'> | DbTransaction;
type SeriesMembershipReadExecutor = Pick<Db, 'select'> | DbTransaction;

export type SeriesMembershipInput = {
  seriesName: string | null;
  seriesIndex?: string | null;
  /** The end of a double issue's number, kept for the primary magazine. Omitted keeps the stored one while its number stays. */
  seriesIndexEnd?: string | null;
  /** Omitted keeps the unit this book already has in that series; null clears it. */
  unit?: SeriesUnit | null;
  /** Omitted keeps the stored one. Only a chapter or issue keeps a volume index. */
  volumeIndex?: string | null;
  /** Omitted keeps a book in the kind of series it is in: see `resolveKind`. */
  kind?: SeriesKind;
};

export type SeriesMembershipRef = {
  seriesId: number;
  seriesName: string;
  seriesIndex: string | null;
  /** Only while it is being written. */
  seriesIndexEnd?: string | null;
  unit: SeriesUnit | null;
  volumeIndex: string | null;
  displayOrder: number;
  expectedBookCount: number | null;
  kind: SeriesKind;
};

export type SeriesMembershipOptions = {
  /** A person named the series: a name only a magazine has means that magazine, for a book that can be one of its issues. */
  joinMagazines?: boolean;
};

type CurrentMembership = { seriesId: number; normalizedName: string; kind: SeriesKind; unit: SeriesUnit | null; volumeIndex: string | null };
type CurrentMemberships = { all: CurrentMembership[]; primary: CurrentMembership | undefined };

function numberEndOf({ seriesIndex, seriesIndexEnd }: SeriesMembershipRef) {
  if (seriesIndexEnd === undefined) return issueNumberEndBeside(seriesIndex);
  return seriesIndex !== null && seriesIndexEnd !== null && Number(seriesIndexEnd) > Number(seriesIndex) ? seriesIndexEnd : null;
}

@Injectable()
export class SeriesMembershipService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly seriesIdentity: SeriesIdentityService,
  ) {}

  async replaceForBook(
    bookId: number,
    memberships: readonly SeriesMembershipInput[] | null | undefined,
    executor: SeriesMembershipExecutor = this.db,
    options: SeriesMembershipOptions = {},
  ): Promise<SeriesMembershipRef[]> {
    const inputs = memberships ?? [];
    const needsCurrent = inputs.some(
      (membership) => membership.unit === undefined || membership.volumeIndex === undefined || membership.kind === undefined,
    );
    const current = needsCurrent ? await this.findCurrent(bookId, executor) : undefined;
    const normalized = await this.normalizeMemberships(bookId, inputs, executor, current, options);

    const removed = await executor
      .delete(bookSeriesMemberships)
      .where(eq(bookSeriesMemberships.bookId, bookId))
      .returning({ seriesId: bookSeriesMemberships.seriesId });

    if (normalized.length > 0) {
      await executor.insert(bookSeriesMemberships).values(
        normalized.map((membership) => ({
          bookId,
          seriesId: membership.seriesId,
          seriesIndex: membership.seriesIndex,
          seriesUnit: membership.unit,
          seriesVolumeIndex: membership.volumeIndex,
          displayOrder: membership.displayOrder,
        })),
      );
    }

    await this.syncPrimaryMetadata(bookId, normalized, executor);
    await this.refreshSortNamesOfChangedSeries(
      removed.map((row) => row.seriesId),
      normalized.map((membership) => membership.seriesId),
      executor,
    );
    const primary = normalized[0];
    if (primary?.kind === 'periodical' && current?.primary?.kind === 'periodical' && current.primary.seriesId !== primary.seriesId) {
      await this.carryNamingOfEmptiedMagazine(current.primary.seriesId, primary.seriesId, executor);
    }
    if (normalized.some((membership) => membership.kind === 'periodical')) await syncIssueOrderDates(executor, [bookId]);
    return normalized;
  }

  /** A series gains or loses a member language when a book joins or leaves it, so its automatic Sort Name is rebuilt. */
  private async refreshSortNamesOfChangedSeries(
    before: readonly number[],
    after: readonly number[],
    executor: SeriesMembershipExecutor,
  ): Promise<void> {
    const kept = new Set(before.filter((id) => after.includes(id)));
    const changed = [...new Set([...before, ...after])].filter((id) => !kept.has(id));
    if (changed.length > 0) await refreshSeriesSortNames(executor, changed);
  }

  /** Call after writing a published date without touching the series: a magazine issue sits at its date. */
  async syncOrderDates(bookIds: readonly number[], executor: Pick<Db, 'execute'> = this.db): Promise<void> {
    await syncIssueOrderDates(executor, bookIds);
  }

  /** `primaryKind` is the kind the source of the series name established; without it the book keeps the kind it has. */
  async syncPrimaryFromMetadata(
    bookId: number,
    executor: SeriesMembershipExecutor = this.db,
    primaryKind?: SeriesKind,
  ): Promise<SeriesMembershipRef[]> {
    const [metadata] = await executor
      .select({
        seriesId: bookMetadata.seriesId,
        seriesName: bookMetadata.seriesName,
        seriesIndex: bookMetadata.seriesIndex,
        seriesUnit: bookMetadata.seriesUnit,
        seriesVolumeIndex: bookMetadata.seriesVolumeIndex,
      })
      .from(bookMetadata)
      .where(eq(bookMetadata.bookId, bookId))
      .limit(1);

    const current = await this.findByBookId(bookId, executor);
    const rest = current
      .filter((membership) => membership.displayOrder !== 0)
      .map((membership) => ({
        seriesName: membership.seriesName,
        seriesIndex: membership.seriesIndex,
        unit: membership.unit,
        volumeIndex: membership.volumeIndex,
        kind: membership.kind,
      }));
    const displayName = this.seriesIdentity.normalizeDisplayName(metadata?.seriesName);

    if (!displayName) return this.replaceForBook(bookId, rest, executor);

    return this.replaceForBook(
      bookId,
      [
        {
          seriesName: displayName,
          seriesIndex: metadata?.seriesIndex ?? null,
          unit: metadata?.seriesUnit ?? null,
          volumeIndex: metadata?.seriesVolumeIndex ?? null,
          kind: primaryKind ?? this.keptKind(displayName, current),
        },
        ...rest,
      ],
      executor,
    );
  }

  async syncPrimaryFromMetadataForBooks(bookIds: number[], executor: SeriesMembershipExecutor = this.db): Promise<void> {
    for (const bookId of bookIds) {
      await this.syncPrimaryFromMetadata(bookId, executor);
    }
  }

  async findByBookId(bookId: number, executor: SeriesMembershipReadExecutor = this.db): Promise<SeriesMembershipRef[]> {
    const map = await this.findByBookIds([bookId], executor);
    return map.get(bookId) ?? [];
  }

  async findByBookIds(bookIds: number[], executor: SeriesMembershipReadExecutor = this.db): Promise<Map<number, SeriesMembershipRef[]>> {
    const result = new Map<number, SeriesMembershipRef[]>();
    if (bookIds.length === 0) return result;

    const rows = await executor
      .select({
        bookId: bookSeriesMemberships.bookId,
        seriesId: bookSeriesMemberships.seriesId,
        seriesName: bookSeries.name,
        seriesIndex: bookSeriesMemberships.seriesIndex,
        unit: bookSeriesMemberships.seriesUnit,
        volumeIndex: bookSeriesMemberships.seriesVolumeIndex,
        displayOrder: bookSeriesMemberships.displayOrder,
        expectedBookCount: bookSeries.expectedBookCount,
        kind: bookSeries.kind,
      })
      .from(bookSeriesMemberships)
      .innerJoin(bookSeries, eq(bookSeries.id, bookSeriesMemberships.seriesId))
      .where(inArray(bookSeriesMemberships.bookId, bookIds))
      .orderBy(asc(bookSeriesMemberships.bookId), asc(bookSeriesMemberships.displayOrder), asc(bookSeriesMemberships.seriesId));

    for (const row of rows) {
      const list = result.get(row.bookId) ?? [];
      list.push({
        seriesId: row.seriesId,
        seriesName: row.seriesName,
        seriesIndex: row.seriesIndex,
        unit: row.unit ?? null,
        volumeIndex: row.volumeIndex ?? null,
        displayOrder: row.displayOrder,
        expectedBookCount: row.expectedBookCount ?? null,
        kind: row.kind,
      });
      result.set(row.bookId, list);
    }

    return result;
  }

  async backfillFromMetadata(executor: Pick<Db, 'execute'> = this.db): Promise<void> {
    await executor.execute(sql`
      INSERT INTO ${bookSeriesMemberships} (book_id, series_id, series_index, series_unit, series_volume_index, display_order)
      SELECT ${bookMetadata.bookId}, ${bookMetadata.seriesId}, ${bookMetadata.seriesIndex}, ${bookMetadata.seriesUnit}, ${bookMetadata.seriesVolumeIndex}, 0
      FROM ${bookMetadata}
      WHERE ${bookMetadata.seriesId} IS NOT NULL
        AND NOT EXISTS (
          SELECT 1
          FROM ${bookSeriesMemberships}
          WHERE ${bookSeriesMemberships.bookId} = ${bookMetadata.bookId}
        )
      ON CONFLICT DO NOTHING
    `);
  }

  async syncPrimaryMetadata(
    bookId: number,
    memberships: readonly SeriesMembershipRef[],
    executor: SeriesMembershipExecutor = this.db,
  ): Promise<void> {
    const primary = memberships[0] ?? null;
    await executor
      .update(bookMetadata)
      .set({
        seriesId: primary?.seriesId ?? null,
        seriesName: primary?.seriesName ?? null,
        seriesIndex: primary?.seriesIndex ?? null,
        seriesUnit: primary?.unit ?? null,
        seriesVolumeIndex: primary?.volumeIndex ?? null,
        issueNumberEnd: primary?.kind === 'periodical' ? numberEndOf(primary) : null,
        // Set by the sync that follows for a magazine issue, and empty for every other book.
        ...(primary?.kind === 'periodical' ? {} : { seriesOrderDate: null }),
        updatedAt: new Date(),
      })
      .where(eq(bookMetadata.bookId, bookId));
    await executor.update(books).set({ updatedAt: new Date() }).where(eq(books.id, bookId));
  }

  private async findCurrent(bookId: number, executor: SeriesMembershipReadExecutor): Promise<CurrentMemberships> {
    const rows = await executor
      .select({
        seriesId: bookSeriesMemberships.seriesId,
        normalizedName: bookSeries.normalizedName,
        kind: bookSeries.kind,
        unit: bookSeriesMemberships.seriesUnit,
        volumeIndex: bookSeriesMemberships.seriesVolumeIndex,
        displayOrder: bookSeriesMemberships.displayOrder,
      })
      .from(bookSeriesMemberships)
      .innerJoin(bookSeries, eq(bookSeries.id, bookSeriesMemberships.seriesId))
      .where(eq(bookSeriesMemberships.bookId, bookId));
    const all = rows.map((row) => ({ ...row, unit: row.unit ?? null, volumeIndex: row.volumeIndex ?? null }));
    return { all, primary: all.find((row) => row.displayOrder === 0) };
  }

  /**
   * The kind a name means for a book that says none: the one the book is already in under that name,
   * else its primary's, because naming the primary anew renames the magazine the issue is in.
   */
  private keptKind(displayName: string, current: readonly SeriesMembershipRef[]): SeriesKind {
    const key = this.seriesIdentity.normalizeName(displayName);
    const held = current.find((membership) => this.seriesIdentity.normalizeName(membership.seriesName) === key);
    return (held ?? current.find((membership) => membership.displayOrder === 0))?.kind ?? 'books';
  }

  private async resolveKind(
    bookId: number,
    membership: SeriesMembershipInput,
    normalizedName: string,
    isPrimary: boolean,
    current: CurrentMemberships | undefined,
    executor: SeriesMembershipReadExecutor,
    options: SeriesMembershipOptions,
  ): Promise<SeriesKind> {
    if (membership.kind) return membership.kind;
    const held = current?.all.find((row) => row.normalizedName === normalizedName);
    if (held) return held.kind;
    if (isPrimary && current?.primary?.kind === 'periodical') return 'periodical';
    if (!options.joinMagazines) return 'books';
    const rows = await executor
      .select({ kind: bookSeries.kind })
      .from(bookSeries)
      .where(
        and(
          eq(bookSeries.normalizedName, normalizedName),
          exists(
            executor
              .select({ one: sql`1` })
              .from(bookSeriesMemberships)
              .where(eq(bookSeriesMemberships.seriesId, bookSeries.id)),
          ),
        ),
      );
    if (rows.length !== 1 || rows[0]!.kind === 'books') return 'books';
    return (await this.canBeIssue(bookId, executor)) ? 'periodical' : 'books';
  }

  /** Novels share names with magazines ("Dragon"), so outside a library of magazines only a file with fixed pages joins one by name. */
  private async canBeIssue(bookId: number, executor: SeriesMembershipReadExecutor): Promise<boolean> {
    const [book] = await executor
      .select({ rules: libraries.regexMetadata, format: bookFiles.format })
      .from(books)
      .innerJoin(libraries, eq(libraries.id, books.libraryId))
      .leftJoin(bookFiles, eq(bookFiles.id, books.primaryFileId))
      .where(eq(books.id, bookId))
      .limit(1);
    return !!book && (isMagazinesRegexMetadata(book.rules) || ['pdf', 'djvu'].includes(book.format ?? '') || isComicFormat(book.format ?? ''));
  }

  /** Issues that moved one by one until none was left were a rename, and the new name takes the old one's file naming. */
  private async carryNamingOfEmptiedMagazine(fromSeriesId: number, toSeriesId: number, executor: Pick<Db, 'select' | 'update'>): Promise<void> {
    const [left] = await executor
      .select({ bookId: bookSeriesMemberships.bookId })
      .from(bookSeriesMemberships)
      .where(eq(bookSeriesMemberships.seriesId, fromSeriesId))
      .limit(1);
    if (!left) await carryMagazineNaming(executor, [fromSeriesId], toSeriesId);
  }

  private async normalizeMemberships(
    bookId: number,
    memberships: readonly SeriesMembershipInput[],
    executor: Pick<Db, 'insert' | 'select'> | DbTransaction,
    current: CurrentMemberships | undefined,
    options: SeriesMembershipOptions,
  ): Promise<SeriesMembershipRef[]> {
    const normalized: SeriesMembershipRef[] = [];
    const seen = new Set<string>();

    for (const membership of memberships) {
      const displayName = this.seriesIdentity.normalizeDisplayName(membership.seriesName);
      const normalizedName = this.seriesIdentity.normalizeName(displayName);
      if (!displayName || !normalizedName || seen.has(normalizedName)) continue;

      const isPrimary = normalized.length === 0;
      const kind = await this.resolveKind(bookId, membership, normalizedName, isPrimary, current, executor, options);
      const seriesId = await this.seriesIdentity.resolveSeriesId(displayName, executor, kind);
      if (seriesId == null) continue;

      seen.add(normalizedName);
      // The unit describes the book's file, so a renamed primary series keeps the primary's unit.
      const kept = current?.all.find((row) => row.seriesId === seriesId) ?? (isPrimary ? current?.primary : undefined);
      const unit = kind === 'periodical' ? 'issue' : membership.unit !== undefined ? membership.unit : (kept?.unit ?? null);
      const volumeIndex = membership.volumeIndex !== undefined ? membership.volumeIndex : (kept?.volumeIndex ?? null);
      normalized.push({
        seriesId,
        seriesName: displayName,
        seriesIndex: membership.seriesIndex ?? null,
        ...(membership.seriesIndexEnd !== undefined ? { seriesIndexEnd: membership.seriesIndexEnd } : {}),
        unit,
        volumeIndex: seriesUnitClass(unit) === 'chapter' ? volumeIndex : null,
        displayOrder: normalized.length,
        expectedBookCount: null,
        kind,
      });
    }

    return normalized;
  }
}
