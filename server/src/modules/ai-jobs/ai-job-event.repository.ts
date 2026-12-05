import { Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, gt, inArray, sql } from 'drizzle-orm';
import { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { DB } from '../../db';
import * as schema from '../../db/schema';
import { aiJobEvents, type AiJobEventRow, type NewAiJobEventRow } from '../../db/schema';
import { AI_JOBS_EVENTS_PAGE, AI_JOBS_EVENTS_PER_JOB } from './ai-jobs.constants';

type Db = NodePgDatabase<typeof schema>;

@Injectable()
export class AiJobEventRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  /** Appends, then trims the job back to its cap: routine `info` rows go first, so failures outlive progress chatter. */
  async append(events: NewAiJobEventRow[]): Promise<void> {
    if (events.length === 0) return;
    await this.db.insert(aiJobEvents).values(events);
    for (const jobId of new Set(events.map((event) => event.jobId))) {
      await this.db.execute(sql`
        delete from ${aiJobEvents}
        where id in (
          select id from ${aiJobEvents}
          where job_id = ${jobId}
          order by (level = 'info') desc, id asc
          limit greatest((select count(*) from ${aiJobEvents} where job_id = ${jobId}) - ${AI_JOBS_EVENTS_PER_JOB}, 0)
        )
      `);
    }
  }

  /** The provider's words from each job's latest failure, for the jobs whose latest failure has them. */
  async latestFailureProviderMessages(jobIds: readonly string[]): Promise<Map<string, string>> {
    if (jobIds.length === 0) return new Map();
    const rows = await this.db
      .selectDistinctOn([aiJobEvents.jobId], {
        jobId: aiJobEvents.jobId,
        message: sql<string | null>`${aiJobEvents.data} ->> 'providerMessage'`,
      })
      .from(aiJobEvents)
      .where(and(inArray(aiJobEvents.jobId, [...jobIds]), eq(aiJobEvents.code, 'failed')))
      .orderBy(aiJobEvents.jobId, desc(aiJobEvents.id));
    return new Map(rows.flatMap((row) => (row.message ? [[row.jobId, row.message] as const] : [])));
  }

  async list(jobId: string, afterId: number | null): Promise<AiJobEventRow[]> {
    return await this.db
      .select()
      .from(aiJobEvents)
      .where(and(eq(aiJobEvents.jobId, jobId), afterId == null ? undefined : gt(aiJobEvents.id, afterId)))
      .orderBy(asc(aiJobEvents.id))
      .limit(AI_JOBS_EVENTS_PAGE);
  }
}
