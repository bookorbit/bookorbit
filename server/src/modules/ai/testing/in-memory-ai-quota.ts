import type { AiQuotaWaitRow } from '../../../db/schema';
import { AiEventsService } from '../ai-events.service';
import type { AiQuotaRepository, AiQuotaWaitValues } from '../ai-quota.repository';
import { AiQuotaService } from '../ai-quota.service';

/** `AiQuotaRepository` over a map, with the same keep-`since` rule as the table. */
export class InMemoryAiQuotaRepository {
  readonly rows = new Map<string, AiQuotaWaitRow>();

  private key(connectionId: number, model: string): string {
    return `${connectionId}\u0000${model}`;
  }

  upsert(values: AiQuotaWaitValues): Promise<AiQuotaWaitRow> {
    const key = this.key(values.connectionId, values.model);
    const existing = this.rows.get(key);
    const row: AiQuotaWaitRow = {
      connectionId: values.connectionId,
      model: values.model,
      since: existing?.since ?? values.at,
      until: values.until,
      known: values.known,
      message: values.message,
      checkedAt: values.at,
    };
    this.rows.set(key, row);
    return Promise.resolve({ ...row });
  }

  remove(connectionId: number, model: string): Promise<boolean> {
    return Promise.resolve(this.rows.delete(this.key(connectionId, model)));
  }

  find(connectionId: number, model: string): Promise<AiQuotaWaitRow | null> {
    const row = this.rows.get(this.key(connectionId, model));
    return Promise.resolve(row ? { ...row } : null);
  }

  listActive(now: Date, connectionIds?: readonly number[]): Promise<AiQuotaWaitRow[]> {
    return Promise.resolve(
      [...this.rows.values()].filter((row) => row.until > now && (connectionIds === undefined || connectionIds.includes(row.connectionId))),
    );
  }

  listDue(input: { endsAfter: Date; checkedBefore: Date; since: Date }): Promise<AiQuotaWaitRow[]> {
    return Promise.resolve(
      [...this.rows.values()].filter((row) => row.until > input.endsAfter && row.checkedAt <= input.checkedBefore && row.since > input.since),
    );
  }

  touch(connectionId: number, model: string, at: Date): Promise<void> {
    const row = this.rows.get(this.key(connectionId, model));
    if (row) row.checkedAt = at;
    return Promise.resolve();
  }

  removeEndedBefore(before: Date): Promise<number> {
    let removed = 0;
    for (const [key, row] of this.rows) {
      if (row.until < before) {
        this.rows.delete(key);
        removed++;
      }
    }
    return Promise.resolve(removed);
  }
}

/** The real `AiQuotaService` over the in-memory table. */
export function createInMemoryAiQuota(events = new AiEventsService()): {
  quota: AiQuotaService;
  repo: InMemoryAiQuotaRepository;
  events: AiEventsService;
} {
  const repo = new InMemoryAiQuotaRepository();
  return { quota: new AiQuotaService(repo as unknown as AiQuotaRepository, events), repo, events };
}
