import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, exists, getTableColumns, gt, inArray, isNotNull, isNull, lt, notExists, or, sql, type SQLWrapper } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { DB } from '../../db';
import * as schema from '../../db/schema';
import {
  annotationPositions,
  annotationSyncState,
  annotationXpointerFailures,
  annotations,
  koboDevices,
  AnnotationPosition,
  AnnotationRow,
  AnnotationSyncStateRow,
  NewAnnotation,
  NewAnnotationPosition,
  NewAnnotationSyncState,
  NewAnnotationXpointerFailure,
} from '../../db/schema';
import type { AnnotationPositionFormat, AnnotationSyncSource } from './annotation.constants';

type Db = NodePgDatabase<typeof schema>;
export type DbTx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Executor = Db | DbTx;

// updated_at has an $onUpdateFn, which Drizzle applies to every builder update that does
// not set it. Bookkeeping writes set it to itself so the row does not look edited.
const keepUpdatedAt = sql`${annotations.updatedAt}`;

export interface XpointerConversionTarget {
  bookFileId: number;
  converterVersion: number;
}

function canPushXpointer(annotationId: SQLWrapper, version: SQLWrapper, bookFileId: SQLWrapper | number, converterVersion: number, userId: number) {
  return sql`(
    not exists (
      select 1 from ${annotationXpointerFailures} f
      where f.annotation_id = ${annotationId} and f.user_id = ${userId} and f.book_file_id = ${bookFileId}
        and f.annotation_version = ${version} and f.converter_version >= ${converterVersion}
        and f.retry_after > now()
    )
    or exists (
      select 1 from ${annotationPositions} ap
      where ap.annotation_id = ${annotationId} and ap.format = 'xpointer'
        and ap.pos0 is not null and ap.status <> 'failed'
        and (ap.book_file_id is null or ap.book_file_id = ${bookFileId})
        and (ap.converter_version is null or ap.converter_version >= ${converterVersion})
    )
  )`;
}

function deviceNeedsEdit(version: SQLWrapper, note: SQLWrapper, appliedVersion: SQLWrapper, deviceContent: SQLWrapper, source: AnnotationSyncSource) {
  const staleNote =
    source === 'koreader' ? sql`or (${deviceContent} is not null and (${deviceContent} ->> 'note') is distinct from ${note})` : sql.empty();
  return sql`(${version} > ${appliedVersion} ${staleNote})`;
}

export interface CanonicalWithPosition {
  annotation: AnnotationRow;
  position: AnnotationPosition | null;
}

@Injectable()
export class AnnotationSyncRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  transaction<T>(fn: (tx: DbTx) => Promise<T>): Promise<T> {
    return this.db.transaction(fn);
  }

  async findStateByDeviceKey(
    userId: number,
    source: AnnotationSyncSource,
    deviceId: string,
    bookId: number,
    externalKey: string,
    ex: Executor = this.db,
  ): Promise<AnnotationSyncStateRow | null> {
    const [row] = await ex
      .select({ state: annotationSyncState })
      .from(annotationSyncState)
      .innerJoin(annotations, eq(annotations.id, annotationSyncState.annotationId))
      .where(
        and(
          eq(annotationSyncState.userId, userId),
          eq(annotationSyncState.source, source),
          eq(annotationSyncState.deviceId, deviceId),
          eq(annotationSyncState.externalKey, externalKey),
          eq(annotations.bookId, bookId),
        ),
      )
      .limit(1);
    return row?.state ?? null;
  }

  async findStateByKeyAnyDevice(
    userId: number,
    source: AnnotationSyncSource,
    externalKey: string,
    bookId: number,
    ex: Executor = this.db,
  ): Promise<{ state: AnnotationSyncStateRow; annotation: AnnotationRow } | null> {
    const [row] = await ex
      .select({ state: annotationSyncState, annotation: annotations })
      .from(annotationSyncState)
      .innerJoin(annotations, eq(annotations.id, annotationSyncState.annotationId))
      .where(
        and(
          eq(annotationSyncState.userId, userId),
          eq(annotationSyncState.source, source),
          eq(annotationSyncState.externalKey, externalKey),
          eq(annotations.bookId, bookId),
        ),
      )
      .orderBy(asc(annotationSyncState.id))
      .limit(1);
    return row ?? null;
  }

  async findAnnotationById(annotationId: number, userId: number, ex: Executor = this.db): Promise<AnnotationRow | null> {
    const [row] = await ex
      .select()
      .from(annotations)
      .where(and(eq(annotations.id, annotationId), eq(annotations.userId, userId)))
      .limit(1);
    return row ?? null;
  }

  async findContentByIds(
    userId: number,
    annotationIds: number[],
    ex: Executor = this.db,
  ): Promise<Pick<AnnotationRow, 'id' | 'version' | 'note' | 'color' | 'style'>[]> {
    if (annotationIds.length === 0) return [];
    return ex
      .select({ id: annotations.id, version: annotations.version, note: annotations.note, color: annotations.color, style: annotations.style })
      .from(annotations)
      .where(and(eq(annotations.userId, userId), inArray(annotations.id, annotationIds)));
  }

  async findDevicePosition(annotationId: number, format: AnnotationPositionFormat, ex: Executor = this.db): Promise<AnnotationPosition | null> {
    const [row] = await ex
      .select()
      .from(annotationPositions)
      .where(and(eq(annotationPositions.annotationId, annotationId), eq(annotationPositions.format, format)))
      .limit(1);
    return row ?? null;
  }

  /**
   * Canonical annotations carrying the given device-creation datetime, with their
   * device-format position. Matches both koreader-origin rows (datetime from the device)
   * and web-origin rows whose datetime was minted for device push.
   */
  async findCanonicalByDeviceDatetime(
    userId: number,
    bookId: number,
    datetime: string,
    format: AnnotationPositionFormat,
    ex: Executor = this.db,
  ): Promise<CanonicalWithPosition[]> {
    const rows = await ex
      .select({ annotation: annotations, position: annotationPositions })
      .from(annotations)
      .leftJoin(annotationPositions, and(eq(annotationPositions.annotationId, annotations.id), eq(annotationPositions.format, format)))
      .where(and(eq(annotations.userId, userId), eq(annotations.bookId, bookId), eq(annotations.deviceCreatedAt, datetime)));
    return rows;
  }

  async insertState(
    state: NewAnnotationSyncState,
    ex: Executor = this.db,
    opts: { keepNewerVersion?: boolean } = {},
  ): Promise<AnnotationSyncStateRow> {
    const [row] = await ex
      .insert(annotationSyncState)
      .values(state)
      .onConflictDoUpdate({
        target: [annotationSyncState.annotationId, annotationSyncState.source, annotationSyncState.deviceId],
        set: {
          externalKey: sql`excluded.external_key`,
          externalCreatedAt: sql`excluded.external_created_at`,
          lastAppliedVersion: opts.keepNewerVersion
            ? sql`greatest(excluded.last_applied_version, ${annotationSyncState.lastAppliedVersion})`
            : sql`excluded.last_applied_version`,
          deviceContent: sql`coalesce(excluded.device_content, ${annotationSyncState.deviceContent})`,
          servedClock: sql`greatest(excluded.served_clock, ${annotationSyncState.servedClock})`,
          deleteAckedAt: sql`excluded.delete_acked_at`,
          lastSyncedAt: new Date(),
        },
      })
      .returning();
    return row;
  }

  async lockAnnotationForSync(annotationId: number, ex: Executor): Promise<void> {
    await ex.select({ id: annotations.id }).from(annotations).where(eq(annotations.id, annotationId)).for('update');
  }

  async insertStateIfMissing(state: NewAnnotationSyncState, ex: Executor): Promise<void> {
    await ex
      .insert(annotationSyncState)
      .values(state)
      .onConflictDoNothing({ target: [annotationSyncState.annotationId, annotationSyncState.source, annotationSyncState.deviceId] });
  }

  async updateState(
    stateId: number,
    patch: Partial<Pick<AnnotationSyncStateRow, 'externalKey' | 'externalCreatedAt' | 'lastAppliedVersion' | 'deleteAckedAt' | 'deviceContent'>>,
    ex: Executor = this.db,
  ): Promise<void> {
    await ex
      .update(annotationSyncState)
      .set({ ...patch, lastSyncedAt: sql`now()` })
      .where(eq(annotationSyncState.id, stateId));
  }

  async touchState(stateId: number, ex: Executor = this.db): Promise<void> {
    await ex
      .update(annotationSyncState)
      .set({ lastSyncedAt: sql`now()` })
      .where(eq(annotationSyncState.id, stateId));
  }

  async createCanonical(
    annotation: NewAnnotation,
    position: Omit<NewAnnotationPosition, 'annotationId' | 'userId'>,
    state: Omit<NewAnnotationSyncState, 'annotationId' | 'userId'>,
    ex: Executor = this.db,
  ): Promise<AnnotationRow> {
    const [row] = await ex.insert(annotations).values(annotation).returning();
    await ex.insert(annotationPositions).values({ ...position, annotationId: row.id, userId: row.userId });
    await ex.insert(annotationSyncState).values({ ...state, annotationId: row.id, userId: row.userId });
    return row;
  }

  /** Applies a content patch and bumps the version; returns the new version. */
  async applyContentPatch(
    annotationId: number,
    patch: Partial<
      Pick<AnnotationRow, 'text' | 'note' | 'color' | 'style' | 'chapterTitle' | 'deviceUpdatedAt' | 'deviceCreatedAt' | 'contentUpdatedAt'>
    >,
    ex: Executor = this.db,
  ): Promise<number> {
    const [row] = await ex
      .update(annotations)
      .set({ ...patch, version: sql`${annotations.version} + 1`, updatedAt: sql`now()` })
      .where(eq(annotations.id, annotationId))
      .returning({ version: annotations.version });
    return row.version;
  }

  async updatePosition(
    annotationId: number,
    format: AnnotationPositionFormat,
    patch: Partial<Pick<AnnotationPosition, 'pos0' | 'pos1' | 'status' | 'converterVersion' | 'extras' | 'bookFileId'>>,
    ex: Executor = this.db,
  ): Promise<void> {
    await ex
      .update(annotationPositions)
      .set({ ...patch, updatedAt: sql`now()` })
      .where(and(eq(annotationPositions.annotationId, annotationId), eq(annotationPositions.format, format)));
  }

  async markPositionPending(annotationId: number, format: AnnotationPositionFormat, ex: Executor = this.db): Promise<void> {
    await ex
      .update(annotationPositions)
      .set({ status: 'pending', updatedAt: sql`now()` })
      .where(and(eq(annotationPositions.annotationId, annotationId), eq(annotationPositions.format, format)));
  }

  /** Marks every live row this device applied for the book as unapplied; returns how many. */
  async resetAppliedVersionsForDeviceBook(
    userId: number,
    source: AnnotationSyncSource,
    deviceId: string,
    bookId: number,
    ex: Executor = this.db,
  ): Promise<number> {
    const liveInBook = ex
      .select({ id: annotations.id })
      .from(annotations)
      .where(and(eq(annotations.userId, userId), eq(annotations.bookId, bookId), isNull(annotations.deletedAt)));
    const rows = await ex
      .update(annotationSyncState)
      .set({ lastAppliedVersion: 0 })
      .where(
        and(
          eq(annotationSyncState.userId, userId),
          eq(annotationSyncState.source, source),
          eq(annotationSyncState.deviceId, deviceId),
          gt(annotationSyncState.lastAppliedVersion, 0),
          inArray(annotationSyncState.annotationId, liveInBook),
        ),
      )
      .returning({ id: annotationSyncState.id });
    return rows.length;
  }

  /** Unacked sync states for one device and book, used for device-deletion detection. */
  async findStatesForDeviceBook(
    userId: number,
    source: AnnotationSyncSource,
    deviceId: string,
    bookId: number,
    ex: Executor = this.db,
  ): Promise<{ state: AnnotationSyncStateRow; annotation: AnnotationRow }[]> {
    return ex
      .select({ state: annotationSyncState, annotation: annotations })
      .from(annotationSyncState)
      .innerJoin(annotations, eq(annotations.id, annotationSyncState.annotationId))
      .where(
        and(
          eq(annotationSyncState.userId, userId),
          eq(annotationSyncState.source, source),
          eq(annotationSyncState.deviceId, deviceId),
          eq(annotations.bookId, bookId),
        ),
      );
  }

  /**
   * Which (device, book) pairs have something for the device: a delete it has not acknowledged, an
   * edit past the version it verified, or an add it can place. Edits applied to a closed book and not
   * yet verified, and adds whose device position already failed at this converter version, wait for
   * the book to be opened; counting them would bring the book back on every sweep.
   */
  async findPendingDeviceBooks(
    userId: number,
    source: AnnotationSyncSource,
    pairs: { deviceId: string; bookId: number; bookFileId: number }[],
    devicePositionFormat: AnnotationPositionFormat,
    converterVersion: number,
  ): Promise<Set<string>> {
    if (pairs.length === 0) return new Set();
    const rows = await this.db.execute<{ device_id: string; book_id: number }>(sql`
      select p.device_id, p.book_id
      from (values ${sql.join(
        pairs.map((pair) => sql`(${pair.deviceId}::text, ${pair.bookId}::int, ${pair.bookFileId}::int)`),
        sql`, `,
      )}) as p(device_id, book_id, book_file_id)
      where exists (
          select 1 from ${annotationSyncState} s
          inner join ${annotations} a on a.id = s.annotation_id
          where s.user_id = ${userId} and s.source = ${source} and s.device_id = p.device_id and a.book_id = p.book_id
            and ((a.deleted_at is not null and s.delete_acked_at is null)
              or (a.deleted_at is null and s.last_applied_version > 0
                and ${deviceNeedsEdit(sql`a.version`, sql`a.note`, sql`s.last_applied_version`, sql`s.device_content`, source)}
                and ${canPushXpointer(sql`a.id`, sql`a.version`, sql`p.book_file_id`, converterVersion, userId)}))
        )
        or exists (
          select 1 from ${annotations} a
          where a.user_id = ${userId} and a.book_id = p.book_id and a.deleted_at is null
            and not exists (
              select 1 from ${annotationSyncState} s
              where s.annotation_id = a.id and s.source = ${source} and s.device_id = p.device_id
            )
            and exists (
              select 1 from ${annotationPositions} ap
              where ap.annotation_id = a.id and ap.format in (${devicePositionFormat}, 'cfi') and ap.status <> 'failed'
            )
            and ${canPushXpointer(sql`a.id`, sql`a.version`, sql`p.book_file_id`, converterVersion, userId)}
        )
    `);
    return new Set(rows.rows.map((row) => `${row.device_id}:${row.book_id}`));
  }

  /** Active annotations of the book with no sync state for this device (push-down adds). */
  async findAddCandidates(
    userId: number,
    source: AnnotationSyncSource,
    deviceId: string,
    bookId: number,
    limit: number,
    requiredPositionFormats?: AnnotationPositionFormat[],
    target?: XpointerConversionTarget,
  ): Promise<AnnotationRow[]> {
    return this.db
      .select(getTableColumns(annotations))
      .from(annotations)
      .where(
        and(
          eq(annotations.userId, userId),
          eq(annotations.bookId, bookId),
          isNull(annotations.deletedAt),
          target ? canPushXpointer(annotations.id, annotations.version, target.bookFileId, target.converterVersion, userId) : undefined,
          notExists(
            this.db
              .select({ one: sql`1` })
              .from(annotationSyncState)
              .where(
                and(
                  eq(annotationSyncState.annotationId, annotations.id),
                  eq(annotationSyncState.source, source),
                  eq(annotationSyncState.deviceId, deviceId),
                ),
              ),
          ),
          requiredPositionFormats?.length
            ? exists(
                this.db
                  .select({ one: sql`1` })
                  .from(annotationPositions)
                  .where(
                    and(
                      eq(annotationPositions.annotationId, annotations.id),
                      inArray(annotationPositions.format, requiredPositionFormats),
                      // A row can record that no place was found. A page full of those would hold back every highlight after them.
                      isNotNull(annotationPositions.pos0),
                    ),
                  ),
              )
            : undefined,
        ),
      )
      .orderBy(asc(annotations.id))
      .limit(limit);
  }

  /** Active annotations whose version is ahead of what this device acknowledged (edits). */
  async findEditCandidates(
    userId: number,
    source: AnnotationSyncSource,
    deviceId: string,
    bookId: number,
    limit: number,
    target?: XpointerConversionTarget,
  ): Promise<{ state: AnnotationSyncStateRow; annotation: AnnotationRow }[]> {
    return this.db
      .select({ state: annotationSyncState, annotation: annotations })
      .from(annotationSyncState)
      .innerJoin(annotations, eq(annotations.id, annotationSyncState.annotationId))
      .where(
        and(
          eq(annotationSyncState.userId, userId),
          eq(annotationSyncState.source, source),
          eq(annotationSyncState.deviceId, deviceId),
          eq(annotations.bookId, bookId),
          isNull(annotations.deletedAt),
          deviceNeedsEdit(annotations.version, annotations.note, annotationSyncState.lastAppliedVersion, annotationSyncState.deviceContent, source),
          target ? canPushXpointer(annotations.id, annotations.version, target.bookFileId, target.converterVersion, userId) : undefined,
        ),
      )
      .orderBy(asc(annotations.id))
      .limit(limit);
  }

  async recordXpointerFailures(rows: NewAnnotationXpointerFailure[]): Promise<void> {
    if (rows.length === 0) return;
    await this.db
      .insert(annotationXpointerFailures)
      .values(rows)
      .onConflictDoUpdate({
        target: [annotationXpointerFailures.annotationId, annotationXpointerFailures.bookFileId],
        set: {
          annotationVersion: sql`excluded.annotation_version`,
          converterVersion: sql`excluded.converter_version`,
          retryAfter: sql`excluded.retry_after`,
        },
        setWhere: sql`excluded.annotation_version >= ${annotationXpointerFailures.annotationVersion}
          and excluded.converter_version >= ${annotationXpointerFailures.converterVersion}`,
      });
  }

  /** Soft-deleted annotations this device has not acknowledged deleting yet. */
  async findDeleteCandidates(
    userId: number,
    source: AnnotationSyncSource,
    deviceId: string,
    bookId: number,
    limit: number,
  ): Promise<{ state: AnnotationSyncStateRow; annotation: AnnotationRow }[]> {
    return this.db
      .select({ state: annotationSyncState, annotation: annotations })
      .from(annotationSyncState)
      .innerJoin(annotations, eq(annotations.id, annotationSyncState.annotationId))
      .where(
        and(
          eq(annotationSyncState.userId, userId),
          eq(annotationSyncState.source, source),
          eq(annotationSyncState.deviceId, deviceId),
          eq(annotations.bookId, bookId),
          isNotNull(annotations.deletedAt),
          isNull(annotationSyncState.deleteAckedAt),
        ),
      )
      .orderBy(asc(annotations.id))
      .limit(limit);
  }

  async listDeviceCreatedAtsForBook(userId: number, bookId: number, ex: Executor = this.db): Promise<Set<string>> {
    const rows = await ex
      .select({ deviceCreatedAt: annotations.deviceCreatedAt })
      .from(annotations)
      .where(and(eq(annotations.userId, userId), eq(annotations.bookId, bookId), isNotNull(annotations.deviceCreatedAt)));
    return new Set(rows.map((row) => row.deviceCreatedAt).filter((value): value is string => value != null));
  }

  /** Bookkeeping writes that must NOT bump the version (no device-visible change). */
  async setDeviceIdentitySilent(annotationId: number, deviceCreatedAt: string, ex: Executor = this.db): Promise<void> {
    await ex.update(annotations).set({ deviceCreatedAt, updatedAt: keepUpdatedAt }).where(eq(annotations.id, annotationId));
  }

  async setDeviceIdentitiesSilent(entries: { annotationId: number; deviceCreatedAt: string }[], ex: Executor = this.db): Promise<void> {
    if (entries.length === 0) return;
    const values = sql.join(
      entries.map((entry) => sql`(${entry.annotationId}::int, ${entry.deviceCreatedAt}::varchar)`),
      sql`, `,
    );
    await ex.execute(sql`
      update ${annotations} set device_created_at = v.device_created_at
      from (values ${values}) as v(annotation_id, device_created_at)
      where ${annotations.id} = v.annotation_id
    `);
  }

  async setDeviceUpdatedAtSilent(annotationId: number, deviceUpdatedAt: string | null, ex: Executor = this.db): Promise<void> {
    await ex.update(annotations).set({ deviceUpdatedAt, updatedAt: keepUpdatedAt }).where(eq(annotations.id, annotationId));
  }

  async setSourceCreatedAtSilent(annotationId: number, sourceCreatedAt: Date, ex: Executor = this.db): Promise<void> {
    await ex
      .update(annotations)
      .set({ sourceCreatedAt, updatedAt: keepUpdatedAt })
      .where(and(eq(annotations.id, annotationId), isNull(annotations.sourceCreatedAt)));
  }

  async setSourceCreatedAtsSilent(entries: { annotationId: number; sourceCreatedAt: Date }[], ex: Executor = this.db): Promise<void> {
    if (entries.length === 0) return;
    const values = sql.join(
      entries.map((entry) => sql`(${entry.annotationId}::int, ${entry.sourceCreatedAt}::timestamptz)`),
      sql`, `,
    );
    await ex.execute(sql`
      update ${annotations} set source_created_at = v.source_created_at
      from (values ${values}) as v(annotation_id, source_created_at)
      where ${annotations.id} = v.annotation_id
        and ${annotations.sourceCreatedAt} is null
    `);
  }

  async bumpVersion(annotationId: number, ex: Executor = this.db): Promise<number> {
    const [row] = await ex
      .update(annotations)
      .set({ version: sql`${annotations.version} + 1`, updatedAt: sql`now()` })
      .where(eq(annotations.id, annotationId))
      .returning({ version: annotations.version });
    return row.version;
  }

  async softDeleteById(annotationId: number, ex: Executor = this.db): Promise<void> {
    await ex
      .update(annotations)
      .set({ deletedAt: sql`now()`, version: sql`${annotations.version} + 1`, updatedAt: sql`now()` })
      .where(and(eq(annotations.id, annotationId), isNull(annotations.deletedAt)));
  }

  async setDeleteAcked(stateId: number, ex: Executor = this.db): Promise<void> {
    await ex
      .update(annotationSyncState)
      .set({ deleteAckedAt: sql`now()`, lastSyncedAt: sql`now()` })
      .where(eq(annotationSyncState.id, stateId));
  }

  async deleteState(stateId: number, ex: Executor = this.db): Promise<void> {
    await ex.delete(annotationSyncState).where(eq(annotationSyncState.id, stateId));
  }

  async findStateByAnnotationAndDevice(
    annotationId: number,
    source: AnnotationSyncSource,
    deviceId: string,
    ex: Executor = this.db,
  ): Promise<AnnotationSyncStateRow | null> {
    const [row] = await ex
      .select()
      .from(annotationSyncState)
      .where(
        and(eq(annotationSyncState.annotationId, annotationId), eq(annotationSyncState.source, source), eq(annotationSyncState.deviceId, deviceId)),
      )
      .limit(1);
    return row ?? null;
  }

  async upsertPosition(position: NewAnnotationPosition, ex: Executor = this.db): Promise<void> {
    await ex
      .insert(annotationPositions)
      .values(position)
      .onConflictDoUpdate({
        target: [annotationPositions.annotationId, annotationPositions.format],
        set: {
          pos0: sql`excluded.pos0`,
          pos1: sql`excluded.pos1`,
          status: sql`excluded.status`,
          converterVersion: sql`excluded.converter_version`,
          extras: sql`excluded.extras`,
          bookFileId: sql`excluded.book_file_id`,
          updatedAt: new Date(),
        },
      });
  }

  async findPositionsByAnnotationIds(
    annotationIds: number[],
    formats: AnnotationPositionFormat[],
    ex: Executor = this.db,
  ): Promise<AnnotationPosition[]> {
    if (annotationIds.length === 0) return [];
    return ex
      .select()
      .from(annotationPositions)
      .where(and(inArray(annotationPositions.annotationId, annotationIds), inArray(annotationPositions.format, formats)));
  }

  async findActiveByBook(userId: number, bookId: number, ex: Executor = this.db): Promise<AnnotationRow[]> {
    return ex
      .select()
      .from(annotations)
      .where(and(eq(annotations.userId, userId), eq(annotations.bookId, bookId), isNull(annotations.deletedAt)))
      .orderBy(asc(annotations.id));
  }

  async findStatesByAnnotation(annotationId: number, userId: number, ex: Executor = this.db): Promise<AnnotationSyncStateRow[]> {
    return ex
      .select()
      .from(annotationSyncState)
      .where(and(eq(annotationSyncState.annotationId, annotationId), eq(annotationSyncState.userId, userId)))
      .orderBy(asc(annotationSyncState.id));
  }

  /** Display names for kobo device ids (sync-state deviceId holds the numeric id as text). */
  async findKoboDeviceNames(deviceIds: number[], ex: Executor = this.db): Promise<Map<string, string>> {
    if (deviceIds.length === 0) return new Map();
    const rows = await ex.select({ id: koboDevices.id, name: koboDevices.name }).from(koboDevices).where(inArray(koboDevices.id, deviceIds));
    return new Map(rows.map((row) => [String(row.id), row.name]));
  }

  /** Earliest external key any device of the source holds for this annotation. */
  async findExternalKeyForAnnotation(annotationId: number, source: AnnotationSyncSource, ex: Executor = this.db): Promise<string | null> {
    const [row] = await ex
      .select({ externalKey: annotationSyncState.externalKey })
      .from(annotationSyncState)
      .where(and(eq(annotationSyncState.annotationId, annotationId), eq(annotationSyncState.source, source)))
      .orderBy(asc(annotationSyncState.id))
      .limit(1);
    return row?.externalKey ?? null;
  }

  /** All sync states of a source for one book, across devices, with their annotations. */
  async findStatesBySourceForBook(
    userId: number,
    source: AnnotationSyncSource,
    bookId: number,
    ex: Executor = this.db,
  ): Promise<{ state: AnnotationSyncStateRow; annotation: AnnotationRow }[]> {
    return ex
      .select({ state: annotationSyncState, annotation: annotations })
      .from(annotationSyncState)
      .innerJoin(annotations, eq(annotations.id, annotationSyncState.annotationId))
      .where(and(eq(annotationSyncState.userId, userId), eq(annotationSyncState.source, source), eq(annotations.bookId, bookId)));
  }

  /**
   * Book ids with annotation changes a Kobo device has not seen: unacked deletions,
   * edits past the acked version, and unserved additions. Additions exclude
   * annotations whose kobo_span conversion already failed at the current resolver
   * version, or checkforchanges would report them forever.
   */
  async findBookIdsWithPendingKoboChanges(
    userId: number,
    deviceId: string,
    opts: { includeAllOrigins: boolean; resolverVersion: number; servedClock: number },
  ): Promise<number[]> {
    const source: AnnotationSyncSource = 'kobo';
    const bookIds = new Set<number>();

    const tombstones = await this.db
      .selectDistinct({ bookId: annotations.bookId })
      .from(annotationSyncState)
      .innerJoin(annotations, eq(annotations.id, annotationSyncState.annotationId))
      .where(
        and(
          eq(annotationSyncState.userId, userId),
          eq(annotationSyncState.source, source),
          eq(annotationSyncState.deviceId, deviceId),
          isNotNull(annotations.deletedAt),
          isNull(annotationSyncState.deleteAckedAt),
        ),
      );
    for (const row of tombstones) bookIds.add(row.bookId);

    const edits = await this.db
      .selectDistinct({ bookId: annotations.bookId })
      .from(annotationSyncState)
      .innerJoin(annotations, eq(annotations.id, annotationSyncState.annotationId))
      .where(
        and(
          eq(annotationSyncState.userId, userId),
          eq(annotationSyncState.source, source),
          eq(annotationSyncState.deviceId, deviceId),
          isNull(annotations.deletedAt),
          or(
            sql`${annotations.version} > ${annotationSyncState.lastAppliedVersion}`,
            and(lt(annotationSyncState.servedClock, opts.servedClock), isNotNull(annotations.contentUpdatedAt)),
          ),
        ),
      );
    for (const row of edits) bookIds.add(row.bookId);

    const notServedToThisDevice = notExists(
      this.db
        .select({ one: sql`1` })
        .from(annotationSyncState)
        .where(
          and(
            eq(annotationSyncState.annotationId, annotations.id),
            eq(annotationSyncState.source, source),
            eq(annotationSyncState.deviceId, deviceId),
          ),
        ),
    );

    const addConditions = opts.includeAllOrigins
      ? and(
          eq(annotations.userId, userId),
          isNull(annotations.deletedAt),
          notServedToThisDevice,
          notExists(
            this.db
              .select({ one: sql`1` })
              .from(annotationPositions)
              .where(
                and(
                  eq(annotationPositions.annotationId, annotations.id),
                  eq(annotationPositions.format, 'kobo_span'),
                  eq(annotationPositions.status, 'failed'),
                  eq(annotationPositions.converterVersion, opts.resolverVersion),
                ),
              ),
          ),
        )
      : and(
          eq(annotations.userId, userId),
          isNull(annotations.deletedAt),
          notServedToThisDevice,
          sql`exists (select 1 from ${annotationSyncState} other where other.annotation_id = ${annotations.id} and other.source = ${source})`,
        );

    const adds = await this.db.selectDistinct({ bookId: annotations.bookId }).from(annotations).where(addConditions);
    for (const row of adds) bookIds.add(row.bookId);

    return [...bookIds];
  }
}
