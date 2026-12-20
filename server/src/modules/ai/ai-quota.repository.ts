import { Inject, Injectable } from '@nestjs/common';
import { and, eq, gt, inArray, lt, lte } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { DB } from '../../db';
import * as schema from '../../db/schema';
import { aiQuotaWaits, type AiQuotaWaitRow } from '../../db/schema';

type Db = NodePgDatabase<typeof schema>;

export interface AiQuotaWaitValues {
  connectionId: number;
  model: string;
  until: Date;
  known: boolean;
  message: string | null;
  at: Date;
}

@Injectable()
export class AiQuotaRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  /** Keeps `since` across refusals, so it stays the first one since a request went through. */
  async upsert(values: AiQuotaWaitValues): Promise<AiQuotaWaitRow> {
    const { connectionId, model, until, known, message, at } = values;
    const [row] = await this.db
      .insert(aiQuotaWaits)
      .values({ connectionId, model, since: at, until, known, message, checkedAt: at })
      .onConflictDoUpdate({ target: [aiQuotaWaits.connectionId, aiQuotaWaits.model], set: { until, known, message, checkedAt: at } })
      .returning();
    return row;
  }

  async remove(connectionId: number, model: string): Promise<boolean> {
    const rows = await this.db
      .delete(aiQuotaWaits)
      .where(and(eq(aiQuotaWaits.connectionId, connectionId), eq(aiQuotaWaits.model, model)))
      .returning({ model: aiQuotaWaits.model });
    return rows.length > 0;
  }

  async find(connectionId: number, model: string): Promise<AiQuotaWaitRow | null> {
    const [row] = await this.db
      .select()
      .from(aiQuotaWaits)
      .where(and(eq(aiQuotaWaits.connectionId, connectionId), eq(aiQuotaWaits.model, model)))
      .limit(1);
    return row ?? null;
  }

  /** Waits still ahead on these connections; one row per model at most, so a handful. */
  listActive(now: Date, connectionIds?: readonly number[]): Promise<AiQuotaWaitRow[]> {
    const ahead = gt(aiQuotaWaits.until, now);
    if (connectionIds === undefined) return this.db.select().from(aiQuotaWaits).where(ahead);
    if (connectionIds.length === 0) return Promise.resolve([]);
    return this.db
      .select()
      .from(aiQuotaWaits)
      .where(and(ahead, inArray(aiQuotaWaits.connectionId, [...connectionIds])));
  }

  /** Waits worth asking about again: still well ahead, not asked lately, not given up on. */
  listDue(input: { endsAfter: Date; checkedBefore: Date; since: Date }): Promise<AiQuotaWaitRow[]> {
    return this.db
      .select()
      .from(aiQuotaWaits)
      .where(and(gt(aiQuotaWaits.until, input.endsAfter), lte(aiQuotaWaits.checkedAt, input.checkedBefore), gt(aiQuotaWaits.since, input.since)));
  }

  async touch(connectionId: number, model: string, at: Date): Promise<void> {
    await this.db
      .update(aiQuotaWaits)
      .set({ checkedAt: at })
      .where(and(eq(aiQuotaWaits.connectionId, connectionId), eq(aiQuotaWaits.model, model)));
  }

  /** Waits that ended long ago without a request clearing them: nothing used the model since. */
  async removeEndedBefore(before: Date): Promise<number> {
    const rows = await this.db.delete(aiQuotaWaits).where(lt(aiQuotaWaits.until, before)).returning({ model: aiQuotaWaits.model });
    return rows.length;
  }
}
