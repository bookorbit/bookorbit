import { createHash } from 'crypto';
import { Inject, Injectable, InternalServerErrorException, Logger, Optional } from '@nestjs/common';
import { SQL, and, asc, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { NodePgDatabase } from 'drizzle-orm/node-postgres';

import type { GroupRule, PublishedDatePrecision, SeriesKind } from '@bookorbit/types';
import { DB } from '../../../db/db.module';
import * as schema from '../../../db/schema';
import { mapWithConcurrency } from '../../../common/utils/batch.utils';
import { buildContentFilterClauses } from '../../../common/utils/content-filter-sql.utils';
import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { resolveTimeZone } from '../../../common/utils/timezone.utils';
import { ContentFilterRepository } from '../../user/content-filter.repository';
import { BookQueryBuilder } from '../../book/book-query-builder.service';
import { MetadataExtractionService } from '../../metadata/metadata-extraction.service';
import { SmartScopeService } from '../../smart-scope/smart-scope.service';
import { KoboDeliveryService, deliveryErrorCode } from './kobo-delivery.service';
import { KoboBookAccessService } from './kobo-book-access.service';
import { KoboBookIdentityService } from './kobo-book-identity.service';
import { normalizeKoboLanguage, selectKoboIsbn } from './kobo-metadata.utils';
import { KoboReadingStateService } from './kobo-reading-state.service';
import { encodeSyncToken } from './kobo-sync-token';
import { KoboTombstoneRepository, type KoboPendingRemoval } from '../kobo-tombstone.repository';

type Db = NodePgDatabase<typeof schema>;

// A device pauses between sync rounds, so wall-clock time for a long delta tracks the number of
// round trips rather than the work inside each one: at five books a page, re-announcing a few
// hundred books cost users tens of minutes of waiting on a mostly idle server.
export const SYNC_PAGE_SIZE = 50;
// A Kobo abandons a sync request after about 30 seconds. Preparing a book can mean a KEPUB
// conversion, so a page of new books on a slow host takes longer than that; once this much of the
// request has gone the page closes early and the device asks for the rest. The margin covers the
// conversion already under way when the budget runs out, and the store page that follows the last one.
export const SYNC_PAGE_TIME_BUDGET_MS = 15_000;
const SNAPSHOT_RECONCILE_BATCH_SIZE = 5000;
const SNAPSHOT_CREATE_BATCH_SIZE = 5000;
const METADATA_SERIALIZER_VERSION = 2;

// Fixed-layout detection opens the EPUB, so a sync never resolves the whole backlog at once.
// Each pass persists what it learns, so a library converges over successive syncs and every
// later sync reads the stored answer instead of touching the filesystem.
const FIXED_LAYOUT_BACKFILL_LIMIT = 500;
const FIXED_LAYOUT_BACKFILL_CONCURRENCY = 8;

// Part of every fixed-layout delivery hash. A device only hears about a book it already holds
// again when that hash moves, so changing this re-announces fixed-layout books. 'r2': from v3.4.0
// the delivery path announced comics converted to kepub as KEPUB instead of EPUB3FL (#1946).
const FIXED_LAYOUT_DELIVERY_REVISION = 'r2';

type EligibleSnapshotRow = {
  bookId: number;
  fileHash: string | null;
  deliveryHash: string;
  metadataHash: string;
  coverImageId: string;
  needsLegacyNumericRemoval?: boolean;
};

type SnapshotSeedRow = {
  bookId: number;
  synced: false;
  pendingDelete: boolean;
  isNew: boolean;
  removedByDevice: false;
  needsLegacyNumericRemoval: boolean;
  fileHash: string | null;
  deliveryHash: string | null;
  metadataHash: string | null;
  coverImageId: string | null;
};

type Snapshot = typeof schema.koboLibrarySnapshots.$inferSelect;

type LegacySnapshot = Pick<typeof schema.koboLegacyLibrarySnapshots.$inferSelect, 'id' | 'legacyDeviceCutoffAt'>;

type KoboDeliverySettings = {
  convertToKepub: boolean;
  forceEnableHyphenation: boolean;
  kepubConversionLimitMb: number;
};

// EPUB3FL tells the device to use its fixed-layout renderer, which is what makes a comic fill
// the screen instead of picking up the reflowable reading margins.
type KoboDeliveryFormat = 'EPUB3' | 'EPUB3FL' | 'KEPUB' | 'PDF';

type FixedLayoutCandidate = {
  fileId: number;
  fileAbsolutePath: string;
  fileFormat: string | null;
  isFixedLayout: boolean | null;
};

type KoboDeliveryInfo = {
  format: KoboDeliveryFormat;
  hash: string;
};

type UserSettingsWithTimeZone = { timezone?: unknown };
type SmartScopeMatch = { name: string; bookIds: number[]; where: SQL | undefined };
// Scoped to a single getDelta/getBookMetadata call so results are shared across the
// fetchEligibleSnapshotRows/fetchEligibleBooksByIds/buildTagItems calls it makes, without
// caching across requests (this service is a singleton).
type SmartScopeMatchCache = Map<number, Promise<Map<number, SmartScopeMatch>>>;

type EligibleIdsResolver = () => Promise<Set<number>>;

/**
 * What a page settles once the device has it. Building a page records none of it, because the
 * device may never receive the page: a book marked synced for a response that never arrived is
 * never offered again (#2250).
 */
export interface KoboSyncPageCommit {
  userId: number;
  deviceId: number;
  snapshotId: number;
  offeredBookIds: number[];
  removedBookIds: number[];
  servedRemovalIds: string[];
  legacyRemovalCompletedBookIds: number[];
}

export interface KoboSyncPage {
  entitlements: unknown[];
  hasMore: boolean;
  syncToken: string;
  commit: KoboSyncPageCommit | null;
}

export interface KoboBookEntry {
  bookId: number;
  koboEntitlementId: string;
  koboCoverImageId: string;
  title: string;
  authors: string[];
  description: string | null;
  publisher: string | null;
  publishedDate: string | null;
  publishedYear: number | null;
  language: string;
  isbn: string | null;
  seriesName: string | null;
  seriesIndex: string | null;
  seriesKind: SeriesKind | null;
  publishedDatePrecision: PublishedDatePrecision | null;
  fileFormat: string;
  fileSizeBytes: number | null;
  fileHash: string | null;
  metadataHash: string;
  deliveryFormat: KoboDeliveryFormat;
  metadataUpdatedAt: Date | null;
  collectionNames: string[];
  addedAt: Date;
  updatedAt: Date;
  deliveryId?: string;
}

/**
 * The size the kepub limit is judged by. A read-along is delivered with its narration stripped, which
 * the download measures after the rebuild; announcing by the size with audio would pick EPUB3 for a
 * book the download then streams as a kepub.
 */
function deliverySizeBytes(row: { fileSizeBytes: number | null; fileMediaOverlayAvailable: boolean | null }): number | null {
  return row.fileMediaOverlayAvailable ? null : row.fileSizeBytes;
}

/**
 * A device orders a series by `NumberFloat`. Issue numbers start again every volume and many magazines
 * have none, so an issue takes its date: 2024.0316, or 2024.03 for a month.
 */
function koboSeries(book: KoboBookEntry) {
  if (!book.seriesName) return { Id: '', Name: '', Number: '', NumberFloat: 0.0 };
  const order = book.seriesKind === 'periodical' ? issueDateNumber(book) : null;
  return {
    Id: `${book.seriesKind === 'periodical' ? 'magazine' : 'series'}_${book.seriesName}`,
    Name: book.seriesName,
    Number: book.seriesIndex ?? order ?? '1',
    NumberFloat: order !== null ? Number(order) : book.seriesIndex != null ? Number(book.seriesIndex) : 1.0,
  };
}

function issueDateNumber({ publishedDate, publishedYear, publishedDatePrecision }: KoboBookEntry): string | null {
  if (!publishedDate) return publishedYear ? String(publishedYear) : null;
  const [year, month, day] = publishedDate.split('-');
  return `${year}.${month}${publishedDatePrecision === 'month' ? '' : day}`;
}

@Injectable()
export class KoboSyncService {
  private readonly logger = new Logger(KoboSyncService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly bookAccessService: KoboBookAccessService,
    private readonly readingStateService: KoboReadingStateService,
    private readonly contentFilterRepository: ContentFilterRepository,
    private readonly bookIdentityService: KoboBookIdentityService,
    private readonly queryBuilder: BookQueryBuilder,
    private readonly smartScopeService: SmartScopeService,
    private readonly metadataExtractionService: MetadataExtractionService,
    private readonly tombstones: KoboTombstoneRepository,
    @Optional() private readonly deliveries?: KoboDeliveryService,
  ) {}

  /**
   * Builds the device's next page without recording that it was sent. The caller passes the
   * page's commit to `commitPage` once it knows the device is still there to receive it.
   */
  async getDelta(userId: number, deviceId: number, deviceToken: string, baseUrl: string): Promise<KoboSyncPage> {
    const deadline = Date.now() + SYNC_PAGE_TIME_BUDGET_MS;
    let snapshot = await this.findDeviceSnapshot(userId, deviceId);
    const smartScopeMatchCache: SmartScopeMatchCache = new Map();

    // Reconciling costs a pass over the whole library, so a device still working through its
    // pending rows skips it: those rows already say what it is owed, and whatever changed while
    // it paged is picked up by the reconcile that opens its next sync.
    if (snapshot) {
      const [rowsPending, removalsPending] = await Promise.all([
        this.hasPendingSnapshotBooks(snapshot.id),
        this.tombstones.hasPending(userId, deviceId),
      ]);
      if (rowsPending || removalsPending) {
        const page = await this.getPageFromSnapshot(
          userId,
          deviceId,
          snapshot.id,
          deviceToken,
          baseUrl,
          smartScopeMatchCache,
          () => this.fetchEligibleBookIds(userId, true, smartScopeMatchCache),
          deadline,
        );
        // Removals of deleted books skip the reconcile as well, but a device owed nothing else would
        // then end this sync without what changed since its last one, so it is sent back for a page
        // that opens with the reconcile.
        return rowsPending ? page : { ...page, hasMore: true };
      }
    }

    const hadDeviceSnapshot = snapshot ? true : await this.hasDeviceSnapshot(userId);
    const legacyNumericRemovalBookIds = snapshot ? new Set<number>() : await this.getLegacyNumericRemovalBookIds(userId, deviceId);
    const eligibleSnapshotRows = await this.fetchEligibleSnapshotRows(userId, hadDeviceSnapshot, smartScopeMatchCache, true);

    if (!snapshot) {
      const created = await this.createSnapshot(userId, deviceId, eligibleSnapshotRows, legacyNumericRemovalBookIds);
      snapshot = created.snapshot;
      if (!created.created) {
        await this.reconcileSnapshot(snapshot.id, eligibleSnapshotRows);
      } else {
        await this.retireLegacySnapshotIfComplete(userId);
      }
    } else {
      await this.reconcileSnapshot(snapshot.id, eligibleSnapshotRows);
    }
    await this.tombstones.prune(userId);

    const eligibleIds = new Set(eligibleSnapshotRows.map((row) => row.bookId));
    return this.getPageFromSnapshot(
      userId,
      deviceId,
      snapshot.id,
      deviceToken,
      baseUrl,
      smartScopeMatchCache,
      () => Promise.resolve(eligibleIds),
      deadline,
    );
  }

  /**
   * Records what a page delivered: its books stop being pending, its removals are done and its
   * served tombstones are dropped. Call it only for a page the device is still waiting for.
   */
  async commitPage(commit: KoboSyncPageCommit | null): Promise<void> {
    if (!commit) return;
    const { userId, deviceId, snapshotId } = commit;

    // All or nothing: a commit that fails part way leaves the page wholly pending, rather than
    // recording some of a page the device is then told failed.
    await this.db.transaction(async (tx) => {
      if (commit.servedRemovalIds.length > 0) {
        await this.tombstones.markServed(userId, deviceId, commit.servedRemovalIds, tx);
        await this.tombstones.prune(userId, tx);
      }
      if (commit.removedBookIds.length > 0) {
        await tx
          .delete(schema.koboSnapshotBooks)
          .where(and(eq(schema.koboSnapshotBooks.snapshotId, snapshotId), inArray(schema.koboSnapshotBooks.bookId, commit.removedBookIds)));
      }
      if (commit.offeredBookIds.length > 0) {
        await tx
          .update(schema.koboSnapshotBooks)
          .set({ synced: true, deliveryRetryAt: null, deliveryFailureCode: null })
          .where(and(eq(schema.koboSnapshotBooks.snapshotId, snapshotId), inArray(schema.koboSnapshotBooks.bookId, commit.offeredBookIds)));
      }
      await this.completeLegacyNumericRemovals(userId, snapshotId, commit.legacyRemovalCompletedBookIds, tx);
    });
  }

  async getBookMetadata(userId: number, bookId: number, deviceToken: string, baseUrl: string): Promise<unknown[]> {
    const booksById = await this.fetchEligibleBooksByIds(userId, [bookId], await this.hasDeviceSnapshot(userId), new Map());
    const book = booksById.get(bookId) ?? null;
    if (!book) return [];
    if (this.deliveries) {
      const device = await this.db.query.koboDevices.findFirst({
        where: and(eq(schema.koboDevices.userId, userId), eq(schema.koboDevices.token, deviceToken)),
      });
      if (device) {
        const delivery = await this.deliveries.offer(userId, device.id, bookId);
        book.fileSizeBytes = delivery.metadata.sizeBytes;
        book.deliveryFormat = this.announcedFormat(book.deliveryFormat, delivery.metadata.format);
        book.deliveryId = delivery.id;
      }
    }
    return [this.buildBookMetadata(book, deviceToken, baseUrl)];
  }

  /** Of the given books, those this device holds: in its library snapshot, and not removed or being removed. */
  async findBookIdsOnDevice(userId: number, deviceId: number, bookIds: number[]): Promise<number[]> {
    if (bookIds.length === 0) return [];
    const rows = await this.db
      .select({ bookId: schema.koboSnapshotBooks.bookId })
      .from(schema.koboSnapshotBooks)
      .innerJoin(schema.koboLibrarySnapshots, eq(schema.koboLibrarySnapshots.id, schema.koboSnapshotBooks.snapshotId))
      .where(
        and(
          eq(schema.koboLibrarySnapshots.userId, userId),
          eq(schema.koboLibrarySnapshots.deviceId, deviceId),
          inArray(schema.koboSnapshotBooks.bookId, bookIds),
          eq(schema.koboSnapshotBooks.pendingDelete, false),
          eq(schema.koboSnapshotBooks.removedByDevice, false),
        ),
      );
    return rows.map((row) => row.bookId);
  }

  async removeBookFromSync(userId: number, deviceId: number, bookId: number): Promise<void> {
    const snapshot = await this.findDeviceSnapshot(userId, deviceId);
    if (!snapshot) return;

    const row = await this.db.query.koboSnapshotBooks.findFirst({
      where: and(eq(schema.koboSnapshotBooks.snapshotId, snapshot.id), eq(schema.koboSnapshotBooks.bookId, bookId)),
    });
    if (!row) return;

    if (row.pendingDelete) {
      await this.db
        .delete(schema.koboSnapshotBooks)
        .where(and(eq(schema.koboSnapshotBooks.snapshotId, snapshot.id), eq(schema.koboSnapshotBooks.bookId, bookId)));
    } else {
      await this.db
        .update(schema.koboSnapshotBooks)
        .set({ removedByDevice: true, synced: true })
        .where(and(eq(schema.koboSnapshotBooks.snapshotId, snapshot.id), eq(schema.koboSnapshotBooks.bookId, bookId)));
    }
  }

  private async findDeviceSnapshot(userId: number, deviceId: number): Promise<Snapshot | undefined> {
    return this.db.query.koboLibrarySnapshots.findFirst({
      where: and(eq(schema.koboLibrarySnapshots.userId, userId), eq(schema.koboLibrarySnapshots.deviceId, deviceId)),
    });
  }

  private async hasPendingSnapshotBooks(snapshotId: number): Promise<boolean> {
    const [row] = await this.db
      .select({ bookId: schema.koboSnapshotBooks.bookId })
      .from(schema.koboSnapshotBooks)
      .where(
        and(
          eq(schema.koboSnapshotBooks.snapshotId, snapshotId),
          eq(schema.koboSnapshotBooks.synced, false),
          or(
            eq(schema.koboSnapshotBooks.pendingDelete, true),
            isNull(schema.koboSnapshotBooks.deliveryRetryAt),
            lte(schema.koboSnapshotBooks.deliveryRetryAt, sql`now()`),
          ),
        ),
      )
      .limit(1);
    return Boolean(row);
  }

  private async fetchEligibleBookIds(
    userId: number,
    needsLegacyNumericRemovalForNewMappings: boolean,
    smartScopeMatchCache: SmartScopeMatchCache,
  ): Promise<Set<number>> {
    const rows = await this.fetchEligibleSnapshotRows(userId, needsLegacyNumericRemovalForNewMappings, smartScopeMatchCache);
    return new Set(rows.map((row) => row.bookId));
  }

  private async hasDeviceSnapshot(userId: number): Promise<boolean> {
    const snapshot = await this.db.query.koboLibrarySnapshots.findFirst({
      where: eq(schema.koboLibrarySnapshots.userId, userId),
      columns: { id: true },
    });
    return Boolean(snapshot);
  }

  private async getLegacyNumericRemovalBookIds(userId: number, deviceId: number): Promise<Set<number>> {
    const legacySnapshot = await this.findLegacySnapshotForDevice(userId, deviceId);
    if (!legacySnapshot) return new Set();

    const legacyBooks = await this.db
      .select({ bookId: schema.koboLegacySnapshotBooks.bookId })
      .from(schema.koboLegacySnapshotBooks)
      .where(eq(schema.koboLegacySnapshotBooks.snapshotId, legacySnapshot.id));
    for (let index = 0; index < legacyBooks.length; index += SNAPSHOT_CREATE_BATCH_SIZE) {
      await this.bookIdentityService.ensureForBooks(
        userId,
        legacyBooks.slice(index, index + SNAPSHOT_CREATE_BATCH_SIZE).map((book) => book.bookId),
        true,
      );
    }

    return new Set(legacyBooks.map((book) => book.bookId));
  }

  private async findLegacySnapshotForDevice(userId: number, deviceId: number): Promise<LegacySnapshot | undefined> {
    const [legacySnapshot] = await this.db
      .select({
        id: schema.koboLegacyLibrarySnapshots.id,
        legacyDeviceCutoffAt: schema.koboLegacyLibrarySnapshots.legacyDeviceCutoffAt,
      })
      .from(schema.koboLegacyLibrarySnapshots)
      .innerJoin(
        schema.koboDevices,
        and(
          eq(schema.koboDevices.id, deviceId),
          eq(schema.koboDevices.userId, userId),
          lte(schema.koboDevices.createdAt, schema.koboLegacyLibrarySnapshots.legacyDeviceCutoffAt),
        ),
      )
      .where(eq(schema.koboLegacyLibrarySnapshots.userId, userId))
      .limit(1);
    return legacySnapshot;
  }

  private async retireLegacySnapshotIfComplete(userId: number): Promise<void> {
    const legacySnapshot = await this.db.query.koboLegacyLibrarySnapshots.findFirst({
      where: eq(schema.koboLegacyLibrarySnapshots.userId, userId),
      columns: { id: true, legacyDeviceCutoffAt: true },
    });
    if (!legacySnapshot || (await this.hasUninitializedLegacyDevices(userId, legacySnapshot.legacyDeviceCutoffAt))) return;

    await this.db
      .delete(schema.koboLegacyLibrarySnapshots)
      .where(and(eq(schema.koboLegacyLibrarySnapshots.id, legacySnapshot.id), eq(schema.koboLegacyLibrarySnapshots.userId, userId)));
  }

  private async hasUninitializedLegacyDevices(userId: number, legacyDeviceCutoffAt?: Date): Promise<boolean> {
    let cutoffAt = legacyDeviceCutoffAt;
    if (!cutoffAt) {
      const legacySnapshot = await this.db.query.koboLegacyLibrarySnapshots.findFirst({
        where: eq(schema.koboLegacyLibrarySnapshots.userId, userId),
        columns: { legacyDeviceCutoffAt: true },
      });
      if (!legacySnapshot) return false;
      cutoffAt = legacySnapshot.legacyDeviceCutoffAt;
    }

    const rows = await this.db
      .select({ id: schema.koboDevices.id })
      .from(schema.koboDevices)
      .leftJoin(schema.koboLibrarySnapshots, eq(schema.koboLibrarySnapshots.deviceId, schema.koboDevices.id))
      .where(and(eq(schema.koboDevices.userId, userId), lte(schema.koboDevices.createdAt, cutoffAt), isNull(schema.koboLibrarySnapshots.id)))
      .limit(1);
    return rows.length > 0;
  }

  private async createSnapshot(
    userId: number,
    deviceId: number,
    eligibleBooks: EligibleSnapshotRow[],
    legacyNumericRemovalBookIds: ReadonlySet<number>,
  ): Promise<{ snapshot: Snapshot; created: boolean }> {
    const seedRows: SnapshotSeedRow[] = [
      ...eligibleBooks.map<SnapshotSeedRow>((book) => ({
        bookId: book.bookId,
        synced: false,
        pendingDelete: false,
        isNew: true,
        removedByDevice: false,
        needsLegacyNumericRemoval: legacyNumericRemovalBookIds.has(book.bookId) || (book.needsLegacyNumericRemoval ?? false),
        fileHash: book.fileHash,
        deliveryHash: book.deliveryHash,
        metadataHash: book.metadataHash,
        coverImageId: book.coverImageId,
      })),
    ];

    const created = await this.db.transaction(async (tx) => {
      const [snapshot] = await tx
        .insert(schema.koboLibrarySnapshots)
        .values({ userId, deviceId })
        .onConflictDoNothing({ target: schema.koboLibrarySnapshots.deviceId })
        .returning();
      if (!snapshot) return null;

      for (let index = 0; index < seedRows.length; index += SNAPSHOT_CREATE_BATCH_SIZE) {
        const chunk = seedRows.slice(index, index + SNAPSHOT_CREATE_BATCH_SIZE);
        await tx
          .insert(schema.koboSnapshotBooks)
          .values(chunk.map((row) => ({ ...row, snapshotId: snapshot.id })))
          .onConflictDoNothing();
      }

      const legacyBookIds = [...legacyNumericRemovalBookIds];
      for (let index = 0; index < legacyBookIds.length; index += SNAPSHOT_CREATE_BATCH_SIZE) {
        const chunk = legacyBookIds.slice(index, index + SNAPSHOT_CREATE_BATCH_SIZE);
        await tx
          .insert(schema.koboSnapshotBooks)
          .values(
            chunk.map((bookId) => ({
              snapshotId: snapshot.id,
              bookId,
              synced: false,
              pendingDelete: true,
              isNew: false,
              removedByDevice: false,
              needsLegacyNumericRemoval: true,
              fileHash: null,
              deliveryHash: null,
              metadataHash: null,
              coverImageId: null,
            })),
          )
          .onConflictDoUpdate({
            target: [schema.koboSnapshotBooks.snapshotId, schema.koboSnapshotBooks.bookId],
            set: { needsLegacyNumericRemoval: true },
          });
      }

      await tx.execute(sql`
        INSERT INTO ${schema.koboSnapshotBooks}
          (snapshot_id, book_id, synced, pending_delete, is_new, removed_by_device, needs_legacy_numeric_removal, file_hash, delivery_hash, metadata_hash)
        SELECT ${snapshot.id}, entitlement.book_id, false, true, false, false, entitlement.needs_legacy_numeric_removal, NULL, NULL, NULL
        FROM ${schema.koboBookEntitlements} AS entitlement
        LEFT JOIN ${schema.koboSnapshotBooks} AS existing
          ON existing.snapshot_id = ${snapshot.id}
         AND existing.book_id = entitlement.book_id
        WHERE entitlement.user_id = ${userId}
          AND existing.book_id IS NULL
        ON CONFLICT DO NOTHING
      `);

      return snapshot;
    });

    if (created) return { snapshot: created, created: true };

    const snapshot = await this.findDeviceSnapshot(userId, deviceId);
    if (!snapshot) throw new InternalServerErrorException('Failed to create Kobo device snapshot');
    return { snapshot, created: false };
  }

  private async reconcileSnapshot(snapshotId: number, eligibleBooks: EligibleSnapshotRow[]) {
    await this.db.transaction(async (tx) => {
      await tx.execute(sql`
        CREATE TEMP TABLE kobo_eligible_books_tmp (
          book_id integer PRIMARY KEY,
          file_hash varchar(64),
          delivery_hash varchar(64) NOT NULL,
          metadata_hash varchar(64) NOT NULL,
          cover_image_id varchar(128) NOT NULL,
          needs_legacy_numeric_removal boolean NOT NULL
        ) ON COMMIT DROP
      `);

      for (let index = 0; index < eligibleBooks.length; index += SNAPSHOT_RECONCILE_BATCH_SIZE) {
        const chunk = eligibleBooks.slice(index, index + SNAPSHOT_RECONCILE_BATCH_SIZE);
        const valueRows = sql.join(
          chunk.map(
            (b) =>
              sql`(${b.bookId}, ${b.fileHash}, ${b.deliveryHash}, ${b.metadataHash}, ${b.coverImageId}, ${b.needsLegacyNumericRemoval ?? false})`,
          ),
          sql`, `,
        );

        await tx.execute(sql`
          INSERT INTO kobo_eligible_books_tmp (book_id, file_hash, delivery_hash, metadata_hash, cover_image_id, needs_legacy_numeric_removal)
          VALUES ${valueRows}
          ON CONFLICT (book_id)
          DO UPDATE
          SET file_hash = EXCLUDED.file_hash,
              delivery_hash = EXCLUDED.delivery_hash,
              metadata_hash = EXCLUDED.metadata_hash,
              cover_image_id = EXCLUDED.cover_image_id,
              needs_legacy_numeric_removal = EXCLUDED.needs_legacy_numeric_removal
        `);
      }

      // Every row the device did not remove itself is sent IsRemoved, delivered or not: a delivered
      // book loses `synced` whenever the device is owed an update for it (a status set on the web, a
      // failed re-delivery), so the flag cannot tell a book on the device from one never sent. A
      // removal for a book the device never had is ignored; skipping one strands the book for good.
      await tx.execute(sql`
        UPDATE ${schema.koboSnapshotBooks} AS sb
        SET pending_delete = true,
            synced = false
        WHERE sb.snapshot_id = ${snapshotId}
          AND sb.pending_delete = false
          AND sb.removed_by_device = false
          AND NOT EXISTS (SELECT 1 FROM kobo_eligible_books_tmp e WHERE e.book_id = sb.book_id)
      `);

      await tx.execute(sql`
        DELETE FROM ${schema.koboSnapshotBooks} AS sb
        WHERE sb.snapshot_id = ${snapshotId}
          AND sb.pending_delete = false
          AND sb.removed_by_device = true
          AND NOT EXISTS (SELECT 1 FROM kobo_eligible_books_tmp e WHERE e.book_id = sb.book_id)
      `);

      await tx.execute(sql`
        INSERT INTO ${schema.koboSnapshotBooks}
          (snapshot_id, book_id, synced, pending_delete, is_new, removed_by_device, needs_legacy_numeric_removal, file_hash, delivery_hash, metadata_hash, cover_image_id)
        SELECT ${snapshotId}, e.book_id, false, false, true, false, e.needs_legacy_numeric_removal, e.file_hash, e.delivery_hash, e.metadata_hash, e.cover_image_id
        FROM kobo_eligible_books_tmp e
        LEFT JOIN ${schema.koboSnapshotBooks} sb
          ON sb.snapshot_id = ${snapshotId}
         AND sb.book_id = e.book_id
        WHERE sb.book_id IS NULL
      `);

      await tx.execute(sql`
        UPDATE ${schema.koboSnapshotBooks} AS sb
        SET pending_delete = false,
            synced = false,
            is_new = true,
            file_hash = e.file_hash,
            delivery_hash = e.delivery_hash,
            metadata_hash = e.metadata_hash,
            cover_image_id = e.cover_image_id
        FROM kobo_eligible_books_tmp e
        WHERE sb.snapshot_id = ${snapshotId}
          AND sb.book_id = e.book_id
          AND sb.pending_delete = true
          AND sb.removed_by_device = false
      `);

      await tx.execute(sql`
        UPDATE ${schema.koboSnapshotBooks} AS sb
        SET removed_by_device = false,
            synced = false,
            is_new = true,
            file_hash = e.file_hash,
            delivery_hash = e.delivery_hash,
            metadata_hash = e.metadata_hash,
            cover_image_id = e.cover_image_id
        FROM kobo_eligible_books_tmp e
        WHERE sb.snapshot_id = ${snapshotId}
          AND sb.book_id = e.book_id
          AND sb.removed_by_device = true
          AND sb.synced = true
          AND sb.pending_delete = false
      `);

      await tx.execute(sql`
        UPDATE ${schema.koboSnapshotBooks} AS sb
        SET delivery_hash = e.delivery_hash
        FROM kobo_eligible_books_tmp e
        WHERE sb.snapshot_id = ${snapshotId}
          AND sb.book_id = e.book_id
          AND sb.pending_delete = false
          AND sb.removed_by_device = false
          AND sb.delivery_hash IS NULL
          AND sb.file_hash IS NOT DISTINCT FROM e.file_hash
      `);

      // The fixed-layout revision moved every comic's hash to re-announce the ones the delivery path
      // told the device were KEPUB. Those all have a kepub delivery record on this device; a comic
      // without one was announced as EPUB3FL before that path existed, so it takes the new hash
      // silently instead of being downloaded again.
      await tx.execute(sql`
        UPDATE ${schema.koboSnapshotBooks} AS sb
        SET delivery_hash = e.delivery_hash
        FROM kobo_eligible_books_tmp e, ${schema.koboLibrarySnapshots} s
        WHERE sb.snapshot_id = ${snapshotId}
          AND sb.book_id = e.book_id
          AND s.id = sb.snapshot_id
          AND sb.pending_delete = false
          AND sb.removed_by_device = false
          AND (
            (sb.delivery_hash = ${this.buildDeliveryHash('EPUB3FL', false)} AND e.delivery_hash = ${this.buildDeliveryHash('EPUB3FL', false, FIXED_LAYOUT_DELIVERY_REVISION)})
            OR (sb.delivery_hash = ${this.buildDeliveryHash('EPUB3FL', true)} AND e.delivery_hash = ${this.buildDeliveryHash('EPUB3FL', true, FIXED_LAYOUT_DELIVERY_REVISION)})
          )
          AND NOT EXISTS (
            SELECT 1 FROM ${schema.koboDeviceDeliveries} d
            WHERE d.user_id = s.user_id
              AND d.device_id = s.device_id
              AND d.book_id = sb.book_id
              AND d.metadata->>'format' = 'kepub'
          )
      `);

      await tx.execute(sql`
        UPDATE ${schema.koboSnapshotBooks} AS sb
        SET synced = false,
            is_new = true,
            file_hash = e.file_hash,
            delivery_hash = e.delivery_hash,
            metadata_hash = e.metadata_hash,
            cover_image_id = e.cover_image_id
        FROM kobo_eligible_books_tmp e
        WHERE sb.snapshot_id = ${snapshotId}
          AND sb.book_id = e.book_id
          AND sb.pending_delete = false
          AND sb.removed_by_device = false
          AND sb.synced = true
          AND (sb.file_hash IS DISTINCT FROM e.file_hash OR sb.delivery_hash IS DISTINCT FROM e.delivery_hash)
      `);

      await tx.execute(sql`
        UPDATE ${schema.koboSnapshotBooks} AS sb
        SET synced = false,
            is_new = sb.cover_image_id IS NOT NULL AND sb.cover_image_id IS DISTINCT FROM e.cover_image_id,
            file_hash = e.file_hash,
            delivery_hash = e.delivery_hash,
            metadata_hash = e.metadata_hash,
            cover_image_id = e.cover_image_id
        FROM kobo_eligible_books_tmp e
        WHERE sb.snapshot_id = ${snapshotId}
          AND sb.book_id = e.book_id
          AND sb.pending_delete = false
          AND sb.removed_by_device = false
          AND sb.synced = true
          AND sb.file_hash IS NOT DISTINCT FROM e.file_hash
          AND sb.delivery_hash IS NOT DISTINCT FROM e.delivery_hash
          AND sb.metadata_hash IS DISTINCT FROM e.metadata_hash
      `);

      // Rows reconciled before cover ids were recorded learn the current one silently, so an
      // upgrade does not re-announce every book and send each device after every cover again.
      await tx.execute(sql`
        UPDATE ${schema.koboSnapshotBooks} AS sb
        SET cover_image_id = e.cover_image_id
        FROM kobo_eligible_books_tmp e
        WHERE sb.snapshot_id = ${snapshotId}
          AND sb.book_id = e.book_id
          AND sb.cover_image_id IS NULL
      `);
    });
  }

  /**
   * Builds the next page of a snapshot. Eligibility is resolved lazily because only the final page
   * needs the full set, and reaching for it on every page is what makes a long delta O(library) per
   * request. Nothing the page delivers is recorded here; that waits for `commitPage`.
   */
  private async getPageFromSnapshot(
    userId: number,
    deviceId: number,
    snapshotId: number,
    deviceToken: string,
    baseUrl: string,
    smartScopeMatchCache: SmartScopeMatchCache,
    resolveEligibleIds: EligibleIdsResolver,
    deadline: number,
  ): Promise<KoboSyncPage> {
    const syncToken = encodeSyncToken();

    const pendingRemovals = await this.tombstones.findPending(userId, deviceId, SYNC_PAGE_SIZE + 1);
    const removals = pendingRemovals.slice(0, SYNC_PAGE_SIZE);
    const rowCapacity = SYNC_PAGE_SIZE - removals.length;

    const pending = await this.db
      .select()
      .from(schema.koboSnapshotBooks)
      .where(
        and(
          eq(schema.koboSnapshotBooks.snapshotId, snapshotId),
          eq(schema.koboSnapshotBooks.synced, false),
          or(
            eq(schema.koboSnapshotBooks.pendingDelete, true),
            isNull(schema.koboSnapshotBooks.deliveryRetryAt),
            lte(schema.koboSnapshotBooks.deliveryRetryAt, sql`now()`),
          ),
        ),
      )
      .orderBy(asc(schema.koboSnapshotBooks.bookId))
      .limit(rowCapacity + 1);

    const hasMore = pendingRemovals.length > SYNC_PAGE_SIZE || pending.length > rowCapacity;
    const page = pending.slice(0, rowCapacity);

    if (removals.length === 0 && page.length === 0) {
      const tagItems = await this.buildTagItems(userId, await resolveEligibleIds(), smartScopeMatchCache);
      return { entitlements: tagItems, hasMore: false, syncToken, commit: null };
    }

    const entitlements: unknown[] = removals.flatMap((removal) => this.buildTombstoneRemovals(removal));
    const commit: KoboSyncPageCommit = {
      userId,
      deviceId,
      snapshotId,
      offeredBookIds: [],
      removedBookIds: [],
      servedRemovalIds: removals.map((removal) => removal.entitlementId),
      legacyRemovalCompletedBookIds: [],
    };
    if (page.length === 0) return { entitlements, hasMore, syncToken, commit };

    const snapshot = await this.db.query.koboLibrarySnapshots.findFirst({ where: eq(schema.koboLibrarySnapshots.id, snapshotId) });

    const identitiesById = await this.bookIdentityService.findByBookIds(
      userId,
      page.map((row) => row.bookId),
    );
    const booksById = await this.fetchEligibleBooksByIds(
      userId,
      page.filter((row) => !row.pendingDelete).map((row) => row.bookId),
      false,
      smartScopeMatchCache,
    );

    let closedEarlyAt: number | null = null;
    for (const [index, row] of page.entries()) {
      // The first row is always handled, so a page that opens past the budget still makes progress.
      if (index > 0 && Date.now() >= deadline) {
        closedEarlyAt = index;
        break;
      }
      const book = row.pendingDelete ? null : (booksById.get(row.bookId) ?? null);
      // A row waiting for an update can leave the synced set before the update is sent. Only the
      // reconcile turns such a row into a removal, and it does not run while any row is pending, so
      // the row is removed here; skipping it kept it pending and stopped every later reconcile.
      if (!book) {
        const identity = identitiesById.get(row.bookId) ?? null;
        if (identity) {
          if (row.needsLegacyNumericRemoval) {
            entitlements.push(this.buildRemovedEntitlement(row.bookId));
            commit.legacyRemovalCompletedBookIds.push(row.bookId);
          }
          entitlements.push(this.buildRemovedEntitlement(identity.entitlementId));
        } else {
          entitlements.push(this.buildRemovedEntitlement(row.bookId));
        }
        commit.removedBookIds.push(row.bookId);
        continue;
      }

      try {
        if (this.deliveries && snapshot) {
          const delivery = await this.deliveries.offer(userId, snapshot.deviceId, row.bookId);
          book.fileSizeBytes = delivery.metadata.sizeBytes;
          book.deliveryFormat = this.announcedFormat(book.deliveryFormat, delivery.metadata.format);
          book.deliveryId = delivery.id;
        }
      } catch (error) {
        this.logger.warn(
          `[kobo.delivery] [fail] userId=${userId} deviceId=${snapshot?.deviceId ?? 'none'} bookId=${row.bookId} code=${deliveryErrorCode(error) ?? 'none'} errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error))}" - preparation deferred for retry`,
        );
        await this.db
          .update(schema.koboSnapshotBooks)
          .set({ deliveryRetryAt: new Date(Date.now() + 300_000), deliveryFailureCode: 'DELIVERY_PREPARATION_FAILED' })
          .where(and(eq(schema.koboSnapshotBooks.snapshotId, snapshotId), eq(schema.koboSnapshotBooks.bookId, row.bookId)));
        continue;
      }
      const readingState = await this.readingStateService.getRawState(userId, row.bookId, snapshot?.deviceId);
      const defaultReadingState = readingState ?? this.buildDefaultReadingState(book.koboEntitlementId);

      if (row.isNew || row.needsLegacyNumericRemoval) {
        if (row.needsLegacyNumericRemoval) {
          entitlements.push(this.buildRemovedEntitlement(row.bookId));
          commit.legacyRemovalCompletedBookIds.push(row.bookId);
        }
        entitlements.push({
          NewEntitlement: {
            BookEntitlement: this.buildBookEntitlement(book),
            BookMetadata: this.buildBookMetadata(book, deviceToken, baseUrl),
            ReadingState: defaultReadingState,
          },
        });
      } else {
        entitlements.push({
          ChangedProductMetadata: {
            BookEntitlement: this.buildBookEntitlement(book),
            BookMetadata: this.buildBookMetadata(book, deviceToken, baseUrl),
          },
        });
        if (readingState) {
          entitlements.push({
            ChangedReadingState: {
              ReadingState: readingState,
            },
          });
        }
      }
      commit.offeredBookIds.push(row.bookId);
    }

    if (closedEarlyAt !== null) {
      this.logger.log(
        `[kobo.sync_page] [end] userId=${userId} deviceId=${deviceId} rowsHandled=${closedEarlyAt} rowsLeft=${page.length - closedEarlyAt} budgetMs=${SYNC_PAGE_TIME_BUDGET_MS} - page closed early to answer before the device gives up; the rest follow on the next page`,
      );
    }

    return { entitlements, hasMore: hasMore || closedEarlyAt !== null, syncToken, commit };
  }

  private async completeLegacyNumericRemovals(
    userId: number,
    snapshotId: number,
    bookIds: number[],
    executor: Pick<Db, 'select' | 'update'> = this.db,
  ): Promise<void> {
    const uniqueBookIds = [...new Set(bookIds)];
    if (uniqueBookIds.length === 0) return;

    await executor
      .update(schema.koboSnapshotBooks)
      .set({ needsLegacyNumericRemoval: false })
      .where(
        and(
          eq(schema.koboSnapshotBooks.snapshotId, snapshotId),
          inArray(schema.koboSnapshotBooks.bookId, uniqueBookIds),
          eq(schema.koboSnapshotBooks.needsLegacyNumericRemoval, true),
        ),
      );

    const stillPendingRows = await executor
      .select({ bookId: schema.koboSnapshotBooks.bookId })
      .from(schema.koboSnapshotBooks)
      .innerJoin(schema.koboLibrarySnapshots, eq(schema.koboLibrarySnapshots.id, schema.koboSnapshotBooks.snapshotId))
      .where(
        and(
          eq(schema.koboLibrarySnapshots.userId, userId),
          inArray(schema.koboSnapshotBooks.bookId, uniqueBookIds),
          eq(schema.koboSnapshotBooks.needsLegacyNumericRemoval, true),
        ),
      );

    const stillPendingBookIds = new Set(stillPendingRows.map((row) => row.bookId));
    const completedBookIds = uniqueBookIds.filter((bookId) => !stillPendingBookIds.has(bookId));
    if (completedBookIds.length === 0) return;
    if (await this.hasUninitializedLegacyDevices(userId)) return;

    await this.bookIdentityService.markLegacyNumericRemovalComplete(userId, completedBookIds, executor);
  }

  private async buildTagItems(userId: number, eligibleIds: Set<number>, smartScopeMatchCache: SmartScopeMatchCache): Promise<unknown[]> {
    const collections = await this.db.query.collections.findMany({
      where: and(eq(schema.collections.userId, userId), eq(schema.collections.syncToKobo, true)),
    });

    const collectionIds = collections.map((c) => c.id);

    const collectionBooks =
      collectionIds.length === 0
        ? []
        : await this.db
            .select({ collectionId: schema.collectionBooks.collectionId, bookId: schema.collectionBooks.bookId })
            .from(schema.collectionBooks)
            .where(inArray(schema.collectionBooks.collectionId, collectionIds));

    const booksByCollection = new Map<number, number[]>();
    for (const row of collectionBooks) {
      const list = booksByCollection.get(row.collectionId) ?? [];
      list.push(row.bookId);
      booksByCollection.set(row.collectionId, list);
    }

    const [accessibleLibraryIds, timeZone] = await Promise.all([
      this.bookAccessService.getAccessibleLibraryIds(userId),
      this.getUserTimeZone(userId),
    ]);
    const smartScopeMatches = await this.getSyncedSmartScopeMatchesCached(userId, accessibleLibraryIds, timeZone, smartScopeMatchCache);

    if (collections.length === 0 && smartScopeMatches.size === 0) return [];

    const now = new Date().toISOString();
    const allEligibleBookIds = [...eligibleIds];
    const identitiesById = await this.bookIdentityService.ensureForBooks(userId, allEligibleBookIds, false);

    const buildTag = (id: string, name: string, bookIds: number[]) => ({
      ChangedTag: {
        Tag: {
          Id: id,
          Name: name,
          Created: now,
          LastModified: now,
          Type: 'UserTag',
          Items: bookIds
            .filter((bookId) => eligibleIds.has(bookId))
            .flatMap((bookId) => {
              const identity = identitiesById.get(bookId);
              return identity ? [{ RevisionId: identity.entitlementId, Type: 'ProductRevisionTagItem' }] : [];
            }),
        },
      },
    });

    const collectionTags = collections.map((col) => buildTag(`col-${col.id}`, col.name, booksByCollection.get(col.id) ?? []));
    const smartScopeTags = [...smartScopeMatches.entries()].map(([scopeId, match]) => buildTag(`ss-${scopeId}`, match.name, match.bookIds));

    return [...collectionTags, ...smartScopeTags];
  }

  // Memoizes getSyncedSmartScopeMatches for the lifetime of a single request (see SmartScopeMatchCache);
  // buildEligibleBooksWhereClause and buildTagItems both need it and would otherwise repeat the same queries.
  private getSyncedSmartScopeMatchesCached(
    userId: number,
    accessibleLibraryIds: number[] | null,
    timeZone: string,
    cache: SmartScopeMatchCache,
  ): Promise<Map<number, SmartScopeMatch>> {
    let pending = cache.get(userId);
    if (!pending) {
      pending = this.getSyncedSmartScopeMatches(userId, accessibleLibraryIds, timeZone);
      cache.set(userId, pending);
    }
    return pending;
  }

  private async getSyncedSmartScopeMatches(
    userId: number,
    accessibleLibraryIds: number[] | null,
    timeZone: string,
  ): Promise<Map<number, SmartScopeMatch>> {
    const scopes = await this.smartScopeService.findKoboSyncScopes(userId);

    if (scopes.length === 0) return new Map();

    const libraryIds = accessibleLibraryIds ?? (await this.db.select({ id: schema.libraries.id }).from(schema.libraries)).map((row) => row.id);

    const matches = await Promise.all(
      scopes.map(async (scope): Promise<[number, SmartScopeMatch]> => {
        // A scope without a filter matches zero books everywhere else in the app
        // (SmartScopeService.findAll/prepareBooksQuery), so mirror that here rather
        // than syncing the whole library for an unconfigured scope.
        if (!scope.filter) {
          return [scope.id, { name: scope.name, bookIds: [], where: undefined }];
        }
        const where = this.queryBuilder.buildWhere(scope.filter as GroupRule, {
          accessibleLibraryIds: libraryIds,
          userId,
          timeZone,
          trustedAccountRequesterAdmin: true,
        });
        const bookIds = await this.fetchSmartScopeBookIds(where);
        return [scope.id, { name: scope.name, bookIds, where }];
      }),
    );

    return new Map<number, SmartScopeMatch>(matches);
  }

  private async fetchSmartScopeBookIds(where: SQL | undefined): Promise<number[]> {
    if (!where) return [];
    const rows = await this.db
      .select({ id: schema.books.id })
      .from(schema.books)
      .leftJoin(schema.bookMetadata, eq(schema.bookMetadata.bookId, schema.books.id))
      .where(where);
    return rows.map((row) => row.id);
  }

  /** The numeric id goes first, as for a pending delete, when the device may still know the book by it. */
  private buildTombstoneRemovals(removal: KoboPendingRemoval): unknown[] {
    const removed = this.buildRemovedEntitlement(removal.entitlementId);
    return removal.legacyBookId === null ? [removed] : [this.buildRemovedEntitlement(removal.legacyBookId), removed];
  }

  private buildRemovedEntitlement(bookId: number | string) {
    const id = String(bookId);
    const now = new Date().toISOString();
    return {
      ChangedEntitlement: {
        BookEntitlement: {
          Accessibility: 'Full',
          ActivePeriod: { From: now },
          Created: now,
          CrossRevisionId: id,
          Id: id,
          IsRemoved: true,
          IsHiddenFromArchive: false,
          IsLocked: false,
          LastModified: now,
          OriginCategory: 'Imported',
          RevisionId: id,
          Status: 'Deleted',
          Type: 'ebook',
        },
        BookMetadata: { CrossRevisionId: id, RevisionId: id, EntitlementId: id, WorkId: id, Title: id },
      },
    };
  }

  private buildBookEntitlement(book: KoboBookEntry) {
    const id = book.koboEntitlementId;
    const addedAt = book.addedAt.toISOString();
    const updatedAt = book.updatedAt.toISOString();
    return {
      Accessibility: 'Full',
      ActivePeriod: { From: addedAt },
      Created: addedAt,
      CrossRevisionId: id,
      Id: id,
      IsRemoved: false,
      IsHiddenFromArchive: false,
      IsLocked: false,
      LastModified: updatedAt,
      OriginCategory: 'Imported',
      RevisionId: id,
      Status: 'Active',
      Type: 'ebook',
    };
  }

  private buildBookMetadata(book: KoboBookEntry, deviceToken: string, baseUrl: string) {
    const id = book.koboEntitlementId;
    const downloadUrl = `${baseUrl}/api/v1/kobo/${deviceToken}/v1/books/${id}/download${book.deliveryId ? `?delivery=${book.deliveryId}` : ''}`;
    const slug = book.title ? book.title.toLowerCase().replace(/[^a-z0-9]/g, '-') : id;
    const publicationDate = book.publishedDate
      ? `${book.publishedDate}T00:00:00.000Z`
      : book.publishedYear
        ? new Date(Date.UTC(book.publishedYear, 0, 1)).toISOString()
        : null;
    const publisher = book.publisher ? { Name: book.publisher, Imprint: book.publisher } : null;
    const series = koboSeries(book);

    return {
      CrossRevisionId: id,
      RevisionId: id,
      EntitlementId: id,
      WorkId: id,
      Title: book.title,
      Slug: slug,
      Description: book.description,
      Publisher: publisher,
      PublicationDate: publicationDate,
      Language: book.language,
      ...(book.isbn ? { ISBN: book.isbn } : {}),
      Genre: '00000000-0000-0000-0000-000000000001',
      CoverImageId: book.koboCoverImageId,
      Contributors: book.authors,
      ContributorRoles: [],
      Series: series,
      Categories: ['00000000-0000-0000-0000-000000000001'],
      IsSocialEnabled: true,
      ExternalIds: [],
      IsPreOrder: false,
      IsInternetArchive: false,
      IsEligibleForKoboLove: false,
      PhoneticPronunciations: {},
      CurrentDisplayPrice: { TotalAmount: 0, CurrencyCode: 'USD' },
      CurrentLoveDisplayPrice: { TotalAmount: 0 },
      DownloadUrls: [{ Format: book.deliveryFormat, Size: book.fileSizeBytes ?? 0, Url: downloadUrl, Platform: 'Generic', DrmType: 'None' }],
    };
  }

  private buildDefaultReadingState(entitlementId: string) {
    const id = entitlementId;
    const now = new Date().toISOString();
    return {
      EntitlementId: id,
      Created: now,
      LastModified: now,
      PriorityTimestamp: now,
      StatusInfo: { LastModified: now, Status: 'ReadyToRead', TimesStartedReading: 0 },
      Statistics: { LastModified: now },
      CurrentBookmark: { LastModified: now, ProgressPercent: 0 },
    };
  }

  private buildMetadataHash(params: {
    title: string | null;
    authors: string[];
    seriesName: string | null;
    seriesIndex: string | null;
    metadataUpdatedAt: Date | null;
    entitlementId: string;
    coverImageId: string;
    language: string;
    isbn: string | null;
  }): string {
    const metaStr = [
      METADATA_SERIALIZER_VERSION,
      params.title ?? '',
      params.authors.join(','),
      params.seriesName ?? '',
      String(params.seriesIndex ?? ''),
      String(params.metadataUpdatedAt ?? ''),
      params.entitlementId,
      params.coverImageId,
      params.language,
      params.isbn ?? '',
    ].join('|');
    return createHash('sha256').update(metaStr).digest('hex').slice(0, 16);
  }

  /**
   * `hyphenate` describes the bytes actually delivered, not the announced format, so a hyphenated
   * kepub and a plain one never collide even when both are announced as EPUB3FL.
   */
  private buildDeliveryHash(format: KoboDeliveryFormat, hyphenate: boolean, revision?: string): string {
    return createHash('sha256')
      .update([format, hyphenate ? 'hyphenate' : 'plain', ...(revision ? [revision] : [])].join('|'))
      .digest('hex')
      .slice(0, 16);
  }

  private getDeliveryInfo(
    fileFormat: string | null,
    fileSizeBytes: number | null,
    settings: KoboDeliverySettings,
    isFixedLayout: boolean | null,
  ): KoboDeliveryInfo {
    const normalizedFormat = (fileFormat ?? 'epub').toLowerCase();

    if (normalizedFormat === 'pdf') {
      return { format: 'PDF', hash: this.buildDeliveryHash('PDF', false) };
    }

    const limitBytes = settings.kepubConversionLimitMb * 1024 * 1024;
    const convertsToKepub = normalizedFormat === 'epub' && settings.convertToKepub && (!fileSizeBytes || fileSizeBytes <= limitBytes);
    const hyphenated = convertsToKepub && settings.forceEnableHyphenation;

    // Announcing EPUB3FL is what earns the full-screen renderer; the bytes are deliberately left
    // alone. A kepub renders full screen just the same once the format says fixed layout, and
    // keeping the conversion preserves the KoboSpan positions two-way progress sync depends on.
    if (isFixedLayout && (normalizedFormat === 'epub' || normalizedFormat === 'kepub')) {
      return { format: 'EPUB3FL', hash: this.buildDeliveryHash('EPUB3FL', hyphenated, FIXED_LAYOUT_DELIVERY_REVISION) };
    }

    if (normalizedFormat === 'kepub') {
      return { format: 'KEPUB', hash: this.buildDeliveryHash('KEPUB', false) };
    }

    if (convertsToKepub) {
      return { format: 'KEPUB', hash: this.buildDeliveryHash('KEPUB', hyphenated) };
    }

    return { format: 'EPUB3', hash: this.buildDeliveryHash('EPUB3', false) };
  }

  /**
   * The format the device is told for a prepared delivery. A fixed-layout book keeps EPUB3FL even
   * when its bytes are a kepub, as `getDeliveryInfo` plans it.
   */
  private announcedFormat(planned: KoboDeliveryFormat, deliveredFormat: string): KoboDeliveryFormat {
    if (deliveredFormat === 'pdf') return 'PDF';
    if (planned === 'EPUB3FL') return 'EPUB3FL';
    return deliveredFormat === 'kepub' ? 'KEPUB' : 'EPUB3';
  }

  /**
   * Resolves the fixed-layout flag for eligible files that have never been checked, and stores what
   * it finds so later syncs read the column instead of the filesystem. Capped per sync because this
   * runs on the whole-library pass; anything left over is picked up by the next sync, which only
   * delays a comic's re-announcement rather than losing it.
   *
   * A file that cannot be read stays null so it is retried later: persisting a read failure as
   * `false` would permanently mark a comic reflowable.
   */
  private async backfillFixedLayout(rows: readonly FixedLayoutCandidate[]): Promise<Map<number, boolean>> {
    const pending = rows
      .filter((row) => row.isFixedLayout === null && (row.fileFormat === 'epub' || row.fileFormat === 'kepub'))
      .slice(0, FIXED_LAYOUT_BACKFILL_LIMIT);
    const resolved = new Map<number, boolean>();
    if (pending.length === 0) return resolved;

    const startedAt = Date.now();
    const detected = await mapWithConcurrency(pending, FIXED_LAYOUT_BACKFILL_CONCURRENCY, async (row) => {
      try {
        return await this.metadataExtractionService.detectFixedLayout(row.fileAbsolutePath, row.fileFormat!);
      } catch {
        return null;
      }
    });

    const fileIdsByValue = new Map<boolean, number[]>();
    detected.forEach((value, index) => {
      if (value === null) return;
      const fileId = pending[index]!.fileId;
      resolved.set(fileId, value);
      const bucket = fileIdsByValue.get(value) ?? [];
      bucket.push(fileId);
      fileIdsByValue.set(value, bucket);
    });

    try {
      for (const [value, fileIds] of fileIdsByValue) {
        // Still-null guard: keeps the write idempotent, avoids clobbering a value a concurrent
        // scan just wrote, and keeps book_files.updatedAt (the KOReader library token and OPDS
        // entry timestamps) from being bumped by a sync that changed nothing.
        await this.db
          .update(schema.bookFiles)
          .set({ isFixedLayout: value })
          .where(and(inArray(schema.bookFiles.id, fileIds), isNull(schema.bookFiles.isFixedLayout)));
      }
    } catch (err) {
      // The detected values are still returned, so this sync announces the right format either
      // way; only the persistence that saves the next sync the work is lost.
      const error = err instanceof Error ? err : new Error(String(err));
      this.logger.warn(
        `[kobo.fixed_layout_backfill] [fail] candidates=${pending.length} errorClass=${error.constructor.name} error="${sanitizeLogValue(error.message)}" - could not persist fixed layout flags`,
      );
      return resolved;
    }

    this.logger.debug(
      `[kobo.fixed_layout_backfill] [end] candidates=${pending.length} resolved=${resolved.size} fixedLayout=${fileIdsByValue.get(true)?.length ?? 0} durationMs=${Date.now() - startedAt} - fixed layout flags backfilled`,
    );
    return resolved;
  }

  private async getDeliverySettings(userId: number): Promise<KoboDeliverySettings> {
    const settings = await this.db.query.koboSyncSettings.findFirst({
      where: eq(schema.koboSyncSettings.userId, userId),
      columns: {
        convertToKepub: true,
        forceEnableHyphenation: true,
        kepubConversionLimitMb: true,
        twoWayProgressSync: true,
      },
    });

    return {
      convertToKepub: settings?.twoWayProgressSync ? true : (settings?.convertToKepub ?? true),
      forceEnableHyphenation: settings?.forceEnableHyphenation ?? false,
      kepubConversionLimitMb: settings?.kepubConversionLimitMb ?? 100,
    };
  }

  private async buildEligibleBooksWhereClause(userId: number, smartScopeMatchCache: SmartScopeMatchCache): Promise<SQL | undefined> {
    const [accessibleLibraryIds, contentFilters, timeZone] = await Promise.all([
      this.bookAccessService.getAccessibleLibraryIds(userId),
      this.contentFilterRepository.findByUserId(userId),
      this.getUserTimeZone(userId),
    ]);

    const libraryAccessFilter =
      accessibleLibraryIds === null
        ? undefined
        : accessibleLibraryIds.length === 0
          ? sql`false`
          : inArray(schema.books.libraryId, accessibleLibraryIds);

    const collectionMembershipFilter = sql`EXISTS (
      SELECT 1
      FROM ${schema.collectionBooks}
      INNER JOIN ${schema.collections}
        ON ${schema.collections.id} = ${schema.collectionBooks.collectionId}
      WHERE ${schema.collectionBooks.bookId} = ${schema.books.id}
        AND ${schema.collections.userId} = ${userId}
        AND ${schema.collections.syncToKobo} = true
    )`;

    const smartScopeMatches = await this.getSyncedSmartScopeMatchesCached(userId, accessibleLibraryIds, timeZone, smartScopeMatchCache);
    const smartScopeFilters = [...smartScopeMatches.values()].map((match) => match.where).filter((where): where is SQL => where !== undefined);
    const membershipFilter = smartScopeFilters.length > 0 ? or(collectionMembershipFilter, ...smartScopeFilters) : collectionMembershipFilter;

    const contentFilterClauses = accessibleLibraryIds !== null ? buildContentFilterClauses(contentFilters, this.db) : [];

    return and(
      eq(schema.books.status, 'present'),
      inArray(schema.bookFiles.format, ['epub', 'kepub']),
      libraryAccessFilter,
      membershipFilter,
      ...contentFilterClauses,
    );
  }

  private async getUserTimeZone(userId: number): Promise<string> {
    const user = await this.db.query.users.findFirst({
      where: eq(schema.users.id, userId),
      columns: { settings: true },
    });
    return resolveTimeZone((user?.settings as UserSettingsWithTimeZone | undefined)?.timezone, 'UTC');
  }

  private async fetchEligibleSnapshotRows(
    userId: number,
    needsLegacyNumericRemovalForNewMappings: boolean,
    smartScopeMatchCache: SmartScopeMatchCache,
    backfillFixedLayout = false,
  ): Promise<EligibleSnapshotRow[]> {
    const whereClause = await this.buildEligibleBooksWhereClause(userId, smartScopeMatchCache);
    if (!whereClause) return [];
    const deliverySettings = await this.getDeliverySettings(userId);

    const rows = await this.db
      .select({
        bookId: schema.books.id,
        title: schema.bookMetadata.title,
        isbn10: schema.bookMetadata.isbn10,
        isbn13: schema.bookMetadata.isbn13,
        language: schema.bookMetadata.language,
        seriesName: schema.bookMetadata.seriesName,
        seriesIndex: schema.bookMetadata.seriesIndex,
        metadataUpdatedAt: schema.bookMetadata.updatedAt,
        coverUpdatedAt: schema.bookMetadata.coverUpdatedAt,
        fileFormat: schema.bookFiles.format,
        fileSizeBytes: schema.bookFiles.sizeBytes,
        fileMediaOverlayAvailable: schema.bookFiles.mediaOverlayAvailable,
        fileHash: schema.bookFiles.fileHash,
        fileId: schema.bookFiles.id,
        fileAbsolutePath: schema.bookFiles.absolutePath,
        isFixedLayout: schema.bookFiles.isFixedLayout,
        authorNamesCsv: sql<string>`coalesce(string_agg(${schema.authors.name}, ',' ORDER BY ${schema.bookAuthors.displayOrder}, ${schema.bookAuthors.authorId}), '')`,
      })
      .from(schema.books)
      .innerJoin(schema.bookFiles, eq(schema.bookFiles.id, schema.books.primaryFileId))
      .leftJoin(schema.bookMetadata, eq(schema.bookMetadata.bookId, schema.books.id))
      .leftJoin(schema.bookAuthors, eq(schema.bookAuthors.bookId, schema.books.id))
      .leftJoin(schema.authors, eq(schema.authors.id, schema.bookAuthors.authorId))
      .where(whereClause)
      .groupBy(
        schema.books.id,
        schema.bookMetadata.title,
        schema.bookMetadata.isbn10,
        schema.bookMetadata.isbn13,
        schema.bookMetadata.language,
        schema.bookMetadata.seriesName,
        schema.bookMetadata.seriesIndex,
        schema.bookMetadata.updatedAt,
        schema.bookMetadata.coverUpdatedAt,
        schema.bookFiles.format,
        schema.bookFiles.sizeBytes,
        schema.bookFiles.fileHash,
        schema.bookFiles.id,
        schema.bookFiles.absolutePath,
        schema.bookFiles.isFixedLayout,
      );

    const identitiesById = await this.bookIdentityService.ensureForBooks(
      userId,
      rows.map((row) => row.bookId),
      needsLegacyNumericRemovalForNewMappings,
    );

    const fixedLayoutByFileId = backfillFixedLayout ? await this.backfillFixedLayout(rows) : new Map<number, boolean>();

    return rows.map((row) => {
      const isFixedLayout = row.isFixedLayout ?? fixedLayoutByFileId.get(row.fileId) ?? null;
      const delivery = this.getDeliveryInfo(row.fileFormat, deliverySizeBytes(row), deliverySettings, isFixedLayout);
      const identity = identitiesById.get(row.bookId);
      const coverImageId = identity
        ? this.bookIdentityService.buildVersionedCoverImageId(identity.coverImageId, row.coverUpdatedAt)
        : String(row.bookId);
      return {
        bookId: row.bookId,
        fileHash: row.fileHash,
        deliveryHash: delivery.hash,
        coverImageId,
        metadataHash: this.buildMetadataHash({
          title: row.title,
          authors: row.authorNamesCsv ? row.authorNamesCsv.split(',').filter((name) => name.length > 0) : [],
          seriesName: row.seriesName,
          seriesIndex: row.seriesIndex,
          metadataUpdatedAt: row.metadataUpdatedAt,
          entitlementId: identity?.entitlementId ?? String(row.bookId),
          coverImageId,
          language: normalizeKoboLanguage(row.language),
          isbn: selectKoboIsbn(row.isbn13, row.isbn10),
        }),
        needsLegacyNumericRemoval: identity?.needsLegacyNumericRemoval ?? false,
      };
    });
  }

  private async fetchEligibleBooksByIds(
    userId: number,
    bookIds: number[],
    needsLegacyNumericRemovalForNewMappings: boolean,
    smartScopeMatchCache: SmartScopeMatchCache,
  ): Promise<Map<number, KoboBookEntry>> {
    const uniqueBookIds = [...new Set(bookIds)];
    if (uniqueBookIds.length === 0) return new Map();

    const whereClause = await this.buildEligibleBooksWhereClause(userId, smartScopeMatchCache);
    if (!whereClause) return new Map();
    const deliverySettings = await this.getDeliverySettings(userId);

    const rows = await this.db
      .select({
        bookId: schema.books.id,
        title: schema.bookMetadata.title,
        description: schema.bookMetadata.description,
        publisher: schema.bookMetadata.publisher,
        publishedDate: schema.bookMetadata.publishedDate,
        publishedYear: schema.bookMetadata.publishedYear,
        publishedDatePrecision: schema.bookMetadata.publishedDatePrecision,
        seriesKind: schema.bookSeries.kind,
        language: schema.bookMetadata.language,
        isbn10: schema.bookMetadata.isbn10,
        isbn13: schema.bookMetadata.isbn13,
        seriesName: schema.bookMetadata.seriesName,
        seriesIndex: schema.bookMetadata.seriesIndex,
        fileFormat: schema.bookFiles.format,
        fileSizeBytes: schema.bookFiles.sizeBytes,
        fileMediaOverlayAvailable: schema.bookFiles.mediaOverlayAvailable,
        fileHash: schema.bookFiles.fileHash,
        isFixedLayout: schema.bookFiles.isFixedLayout,
        metadataUpdatedAt: schema.bookMetadata.updatedAt,
        coverUpdatedAt: schema.bookMetadata.coverUpdatedAt,
        addedAt: schema.books.addedAt,
        updatedAt: schema.books.updatedAt,
      })
      .from(schema.books)
      .innerJoin(schema.bookFiles, eq(schema.bookFiles.id, schema.books.primaryFileId))
      .leftJoin(schema.bookMetadata, eq(schema.bookMetadata.bookId, schema.books.id))
      .leftJoin(schema.bookSeries, eq(schema.bookSeries.id, schema.bookMetadata.seriesId))
      .where(and(whereClause, inArray(schema.books.id, uniqueBookIds)));

    if (rows.length === 0) return new Map();

    const fetchedBookIds = rows.map((row) => row.bookId);
    const [authorRows, collectionRows] = await Promise.all([
      this.db
        .select({ bookId: schema.bookAuthors.bookId, name: schema.authors.name })
        .from(schema.bookAuthors)
        .innerJoin(schema.authors, eq(schema.authors.id, schema.bookAuthors.authorId))
        .where(inArray(schema.bookAuthors.bookId, fetchedBookIds))
        .orderBy(schema.bookAuthors.displayOrder),
      this.db
        .select({ bookId: schema.collectionBooks.bookId, name: schema.collections.name })
        .from(schema.collectionBooks)
        .innerJoin(
          schema.collections,
          and(
            eq(schema.collections.id, schema.collectionBooks.collectionId),
            eq(schema.collections.userId, userId),
            eq(schema.collections.syncToKobo, true),
          ),
        )
        .where(inArray(schema.collectionBooks.bookId, fetchedBookIds)),
    ]);

    const authorsByBook = new Map<number, string[]>();
    for (const row of authorRows) {
      const names = authorsByBook.get(row.bookId) ?? [];
      names.push(row.name);
      authorsByBook.set(row.bookId, names);
    }

    const collectionsByBook = new Map<number, string[]>();
    for (const row of collectionRows) {
      const names = collectionsByBook.get(row.bookId) ?? [];
      if (!names.includes(row.name)) names.push(row.name);
      collectionsByBook.set(row.bookId, names);
    }

    const identitiesById = await this.bookIdentityService.ensureForBooks(userId, fetchedBookIds, needsLegacyNumericRemovalForNewMappings);
    const byId = new Map<number, KoboBookEntry>();
    for (const row of rows) {
      const authors = authorsByBook.get(row.bookId) ?? [];
      const delivery = this.getDeliveryInfo(row.fileFormat, deliverySizeBytes(row), deliverySettings, row.isFixedLayout);
      const identity = identitiesById.get(row.bookId);
      if (!identity) continue;
      const coverImageId = this.bookIdentityService.buildVersionedCoverImageId(identity.coverImageId, row.coverUpdatedAt);
      const language = normalizeKoboLanguage(row.language);
      const isbn = selectKoboIsbn(row.isbn13, row.isbn10);
      byId.set(row.bookId, {
        bookId: row.bookId,
        koboEntitlementId: identity.entitlementId,
        koboCoverImageId: coverImageId,
        title: row.title ?? `Book ${row.bookId}`,
        authors,
        description: row.description,
        publisher: row.publisher,
        publishedDate: row.publishedDate,
        publishedYear: row.publishedYear,
        language,
        isbn,
        seriesName: row.seriesName,
        seriesIndex: row.seriesIndex,
        seriesKind: row.seriesKind,
        publishedDatePrecision: row.publishedDatePrecision,
        fileFormat: row.fileFormat ?? 'epub',
        fileSizeBytes: row.fileSizeBytes,
        fileHash: row.fileHash,
        deliveryFormat: delivery.format,
        metadataHash: this.buildMetadataHash({
          title: row.title,
          authors,
          seriesName: row.seriesName,
          seriesIndex: row.seriesIndex,
          metadataUpdatedAt: row.metadataUpdatedAt,
          entitlementId: identity.entitlementId,
          coverImageId,
          language,
          isbn,
        }),
        metadataUpdatedAt: row.metadataUpdatedAt,
        collectionNames: collectionsByBook.get(row.bookId) ?? [],
        addedAt: row.addedAt,
        updatedAt: row.updatedAt,
      });
    }

    return byId;
  }
}
