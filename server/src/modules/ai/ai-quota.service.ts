import { Injectable, Logger } from '@nestjs/common';
import type { AiQuotaWait } from '@bookorbit/types';

import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import type { AiQuotaWaitRow } from '../../db/schema';
import { AI_EVENTS, AiEventsService, type AiQuotaClearedEvent } from './ai-events.service';
import { AiQuotaRepository } from './ai-quota.repository';

/** A stated reset is honoured up to this far out; a monthly allowance fits. */
export const AI_QUOTA_MAX_WAIT_MS = 35 * 24 * 60 * 60_000;
/** With no reset time given, work and checks try again after this long. */
export const AI_QUOTA_RECHECK_MS = 15 * 60_000;
/** Added to a stated reset, so work does not arrive ahead of the provider's clock. */
export const AI_QUOTA_MARGIN_MS = 60_000;
/** A wait that ended this long ago and that nothing cleared is dropped; nothing used the model since. */
export const AI_QUOTA_ENDED_KEEP_MS = 2 * 24 * 60 * 60_000;
/** Shorter waits are a pace: the request holds the connection and tries again itself. */
export const AI_QUOTA_MIN_WAIT_SECONDS = 600;

export interface AiQuotaRefusal {
  /** Seconds until the provider said the quota resets; null when it did not say. */
  resetAfterSeconds: number | null;
  /** The provider's words, secrets removed. */
  message: string | null;
}

/**
 * Models whose usage quota the provider said is used up, per connection. A refusal records or moves
 * the wait; any answer from the provider on the model ends it. Work waits until `until`: the stated
 * reset, or the next check when none was stated.
 */
@Injectable()
export class AiQuotaService {
  private readonly logger = new Logger(AiQuotaService.name);

  constructor(
    private readonly repo: AiQuotaRepository,
    private readonly events: AiEventsService,
  ) {}

  async record(connectionId: number, model: string, refusal: AiQuotaRefusal, now = new Date()): Promise<AiQuotaWaitRow> {
    const known = refusal.resetAfterSeconds !== null;
    const waitMs = known ? Math.min(refusal.resetAfterSeconds! * 1000 + AI_QUOTA_MARGIN_MS, AI_QUOTA_MAX_WAIT_MS) : AI_QUOTA_RECHECK_MS;
    const until = new Date(now.getTime() + waitMs);
    const row = await this.repo.upsert({ connectionId, model, until, known, message: refusal.message, at: now });
    this.logger.warn(
      `[ai-quota] [wait] connection=${connectionId} model=${sanitizeLogValue(model)} known=${known} until=${until.toISOString()} since=${row.since.toISOString()} - The provider's quota is used up`,
    );
    return row;
  }

  /** A request on the model went through. Resumes the work that waited on it. */
  async clear(connectionId: number, model: string): Promise<boolean> {
    const removed = await this.repo.remove(connectionId, model);
    if (removed) {
      this.logger.log(`[ai-quota] [clear] connection=${connectionId} model=${sanitizeLogValue(model)} - The provider's quota is back`);
      this.events.emit(AI_EVENTS.QUOTA_CLEARED, { connectionId, model } satisfies AiQuotaClearedEvent);
    }
    return removed;
  }

  find(connectionId: number, model: string): Promise<AiQuotaWaitRow | null> {
    return this.repo.find(connectionId, model);
  }

  /** The wait still ahead for this connection and model, or null. */
  async holding(connectionId: number, model: string, now = new Date()): Promise<AiQuotaWaitRow | null> {
    const row = await this.repo.find(connectionId, model);
    return row && row.until > now ? row : null;
  }

  /** Waits still ahead, by connection, for the AI settings. */
  async activeByConnection(connectionIds?: readonly number[], now = new Date()): Promise<Map<number, AiQuotaWait[]>> {
    const byConnection = new Map<number, AiQuotaWait[]>();
    for (const row of await this.repo.listActive(now, connectionIds)) {
      const list = byConnection.get(row.connectionId) ?? [];
      list.push(toQuotaWait(row));
      byConnection.set(row.connectionId, list);
    }
    for (const list of byConnection.values()) list.sort((a, b) => a.model.localeCompare(b.model));
    return byConnection;
  }

  /** Waits worth asking the provider about again: more than ten minutes ahead and not asked in the last check's interval. */
  due(now = new Date()): Promise<AiQuotaWaitRow[]> {
    return this.repo.listDue({
      endsAfter: new Date(now.getTime() + AI_QUOTA_MIN_WAIT_SECONDS * 1000),
      checkedBefore: new Date(now.getTime() - AI_QUOTA_RECHECK_MS + 60_000),
      since: new Date(now.getTime() - AI_QUOTA_MAX_WAIT_MS),
    });
  }

  touch(connectionId: number, model: string, now = new Date()): Promise<void> {
    return this.repo.touch(connectionId, model, now);
  }

  removeEnded(now = new Date()): Promise<number> {
    return this.repo.removeEndedBefore(new Date(now.getTime() - AI_QUOTA_ENDED_KEEP_MS));
  }
}

export function toQuotaWait(row: AiQuotaWaitRow): AiQuotaWait {
  return {
    model: row.model,
    until: row.until.toISOString(),
    known: row.known,
    since: row.since.toISOString(),
    message: row.message,
  };
}

/** True when a wait this long is a used-up quota rather than a pace to slow to. */
export function isQuotaWait(seconds: number | undefined): boolean {
  return seconds !== undefined && seconds > AI_QUOTA_MIN_WAIT_SECONDS;
}
