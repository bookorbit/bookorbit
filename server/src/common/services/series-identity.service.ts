import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { SeriesKind } from '@bookorbit/types';

import { DB } from '../../db';
import * as schema from '../../db/schema';
import { bookMetadata, bookSeries, bookSeriesMemberships } from '../../db/schema';
import { repairIssueOrderDates } from '../../db/series-order-date-sql';
import { sanitizeLogValue } from '../utils/log-sanitize.utils';
import {
  normalizeMetadataText,
  normalizeMetadataTextKey,
  normalizeMetadataTextKeySql,
  normalizeMetadataTextOrNullSql,
} from '../utils/metadata-text-normalize.utils';

type Db = NodePgDatabase<typeof schema>;
type SeriesWriteExecutor = Pick<Db, 'insert'>;
type SeriesPatchExecutor = Pick<Db, 'insert' | 'select'>;

@Injectable()
export class SeriesIdentityService implements OnModuleInit {
  private readonly logger = new Logger(SeriesIdentityService.name);

  constructor(@Inject(DB) private readonly db: Db) {}

  async onModuleInit(): Promise<void> {
    const start = Date.now();
    try {
      await this.db.transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL statement_timeout = 0`);
        await this.backfillMissingSeriesIds(tx);
        await this.backfillMissingSeriesMemberships(tx);
        await repairIssueOrderDates(tx);
      });
      this.logger.log(`[series.backfill] [end] durationMs=${Date.now() - start} - series id and membership backfill completed`);
    } catch (err) {
      const e = err as Error & { cause?: unknown };
      const cause = e.cause instanceof Error ? e.cause.message : e.message;
      this.logger.error(
        `[series.backfill] [fail] durationMs=${Date.now() - start} errorClass=${e.name} error="${sanitizeLogValue(cause)}" - series id backfill failed; continuing startup`,
      );
    }
  }

  normalizeName(name: string | null | undefined): string | null {
    return normalizeMetadataTextKey(name);
  }

  normalizeDisplayName(name: string | null | undefined): string | null {
    return normalizeMetadataText(name);
  }

  /** A magazine and a book series may share a name, so the kind is part of which series a name means. */
  async resolveSeriesId(
    name: string | null | undefined,
    executor: SeriesWriteExecutor = this.db,
    kind: SeriesKind = 'books',
  ): Promise<number | null> {
    const displayName = this.normalizeDisplayName(name);
    const normalizedName = this.normalizeName(displayName);
    if (!displayName || !normalizedName) return null;

    const [row] = await executor
      .insert(bookSeries)
      .values({ name: displayName, normalizedName, kind })
      .onConflictDoUpdate({
        target: [bookSeries.normalizedName, bookSeries.kind],
        set: { updatedAt: new Date() },
      })
      .returning({ id: bookSeries.id });

    return row?.id ?? null;
  }

  /**
   * `kind` says which series the name means. Without it, `bookIds` names the books the patch is for:
   * issues that are all in magazines stay in one, as the membership sync that follows decides too.
   */
  async resolveMetadataPatch<T extends Partial<typeof bookMetadata.$inferInsert>>(
    fields: T,
    executor: SeriesPatchExecutor = this.db,
    target: { kind?: SeriesKind; bookIds?: readonly number[] } = {},
  ): Promise<T> {
    if (!Object.prototype.hasOwnProperty.call(fields, 'seriesName') || fields.seriesName === undefined) {
      return fields;
    }

    const displayName = this.normalizeDisplayName(fields.seriesName);
    const kind = target.kind ?? (displayName && target.bookIds?.length ? await this.primaryKindOf(target.bookIds, executor) : 'books');
    const seriesId = await this.resolveSeriesId(displayName, executor, kind);
    return { ...fields, seriesName: displayName, seriesId };
  }

  private async primaryKindOf(bookIds: readonly number[], executor: Pick<Db, 'select'>): Promise<SeriesKind> {
    const rows = await executor
      .select({ kind: bookSeries.kind })
      .from(bookSeriesMemberships)
      .innerJoin(bookSeries, eq(bookSeries.id, bookSeriesMemberships.seriesId))
      .where(and(inArray(bookSeriesMemberships.bookId, [...bookIds]), eq(bookSeriesMemberships.displayOrder, 0)))
      .groupBy(bookSeries.kind);
    return rows.length === 1 && rows[0]!.kind === 'periodical' ? 'periodical' : 'books';
  }

  async backfillMissingSeriesIds(executor: Pick<Db, 'execute'> = this.db): Promise<void> {
    await executor.execute(sql`
      WITH normalized AS (
        SELECT ${normalizeMetadataTextOrNullSql(bookMetadata.seriesName)} AS display_name
        FROM ${bookMetadata}
        LEFT JOIN book_series held ON held.id = ${bookMetadata.seriesId}
        WHERE ${bookMetadata.seriesName} IS NOT NULL
          AND (held.id IS NULL OR held.normalized_name IS DISTINCT FROM ${normalizeMetadataTextKeySql(normalizeMetadataTextOrNullSql(bookMetadata.seriesName))})
      )
      INSERT INTO book_series (name, normalized_name)
      SELECT min(display_name), ${normalizeMetadataTextKeySql(sql`display_name`)}
      FROM normalized
      WHERE display_name IS NOT NULL
      GROUP BY ${normalizeMetadataTextKeySql(sql`display_name`)}
      ON CONFLICT (normalized_name, kind)
      DO NOTHING
    `);

    await executor.execute(sql`
      WITH normalized AS (
        SELECT
          ${bookMetadata.bookId} AS book_id,
          ${normalizeMetadataTextOrNullSql(bookMetadata.seriesName)} AS display_name
        FROM ${bookMetadata}
      )
      UPDATE ${bookMetadata}
      SET series_id = ${bookSeries.id}
      FROM normalized, ${bookSeries}
      WHERE ${bookMetadata.bookId} = normalized.book_id
        AND normalized.display_name IS NOT NULL
        AND ${normalizeMetadataTextKeySql(sql`normalized.display_name`)} = ${bookSeries.normalizedName}
        AND ${bookSeries.kind} = 'books'
        AND NOT EXISTS (
          SELECT 1 FROM book_series held
          WHERE held.id = ${bookMetadata.seriesId}
            AND held.normalized_name = ${bookSeries.normalizedName}
        )
    `);

    await executor.execute(sql`
      UPDATE ${bookMetadata}
      SET series_id = NULL
      WHERE (${bookMetadata.seriesName} IS NULL OR ${normalizeMetadataTextOrNullSql(bookMetadata.seriesName)} IS NULL)
        AND ${bookMetadata.seriesId} IS NOT NULL
    `);
  }

  async backfillMissingSeriesMemberships(executor: Pick<Db, 'execute'> = this.db): Promise<void> {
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

  /** The series of a name: the book series unless a kind is asked for, or only a magazine has it. */
  async findIdByName(name: string, executor: Pick<Db, 'select'> = this.db, kind?: SeriesKind): Promise<number | null> {
    const normalizedName = this.normalizeName(name);
    if (!normalizedName) return null;
    const [row] = await executor
      .select({ id: bookSeries.id })
      .from(bookSeries)
      .where(and(eq(bookSeries.normalizedName, normalizedName), kind ? eq(bookSeries.kind, kind) : undefined))
      .orderBy(asc(bookSeries.kind))
      .limit(1);
    return row?.id ?? null;
  }
}
