import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import {
  AI_JOB_ACTIONS,
  STORY_GUIDE_FEATURE,
  type AiJobModels,
  type AiJobQueueAction,
  type JobActionKind,
  type JobCounts,
  type JobExtra,
  type JobStatus,
  type JobSubject,
} from '@bookorbit/types';

import { dailyHoursOpenAt } from '../../common/utils/daily-hours.utils';
import type { RequestUser } from '../../common/types/request-user';
import { JobChangesService } from '../jobs/job-changes.service';
import type { JobAccess, JobSource, JobViewer, SourceActionResult, SourceCountQuery, SourceListQuery, SourceRow } from '../jobs/job-source';
import { JobSourceRegistry } from '../jobs/job-source.registry';
import { AiFeatureRegistry } from './ai-feature.registry';
import { AI_JOB_CHANGED, AiJobChanges, type AiJobChange } from './ai-job-changes.service';
import { mayRun } from './ai-job-checks.service';
import { AiJobEventRepository } from './ai-job-event.repository';
import { AiJobQueueService, managesAiJobs } from './ai-job-queue.service';
import { AiJobRepository, type AiJobPageRow } from './ai-job.repository';
import { AI_JOBS_FAILED_VISIBLE_MS } from './ai-jobs.constants';
import { AI_JOBS_PORTS, type AiJobsPorts, type AiQuotaHold } from './ai-jobs.ports';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface StoryGuideJobRow extends SourceRow {
  job: AiJobPageRow;
}

function extraOf(providerMessage: string | undefined, quota: JobExtra['quota'], startsAt: Date | null): JobExtra | null {
  if (!providerMessage && !quota && !startsAt) return null;
  return { ...(providerMessage ? { providerMessage } : {}), ...(quota ? { quota } : {}), ...(startsAt ? { startsAt: startsAt.toISOString() } : {}) };
}

/** A job waiting on, or stopped by, a used-up quota; a paused one says when it tries again. */
function quotaOf(job: AiJobPageRow, holds: ReadonlyMap<string, AiQuotaHold | null>): JobExtra['quota'] {
  if (job.reason !== 'quota') return undefined;
  if (job.status !== 'paused') return job.status === 'failed' ? {} : undefined;
  const hold = holds.get(modelsKey(job.models));
  return hold ? { until: hold.until.toISOString(), known: hold.known } : {};
}

function modelsKey(models: AiJobModels | null): string {
  return JSON.stringify(models ?? {});
}

function isAiAction(action: JobActionKind): action is AiJobQueueAction {
  return (AI_JOB_ACTIONS as readonly string[]).includes(action);
}

/**
 * Story-guide builds in the Jobs area: the `story-guides` feature's AI jobs, whose statuses map one
 * to one. One lane, so queued jobs carry their place in it. Actions are the AI area's own, under its
 * rules; a later AI feature that runs jobs gets its own type.
 */
@Injectable()
export class StoryGuideJobSource implements JobSource<StoryGuideJobRow>, OnModuleInit, OnModuleDestroy {
  readonly type = 'story-guide' as const;
  readonly failedWindowMs = AI_JOBS_FAILED_VISIBLE_MS;
  private readonly bridge = (change: AiJobChange): void => {
    if (change.feature !== STORY_GUIDE_FEATURE) return;
    this.changes.notify({ type: this.type, ownerId: change.requestedBy, state: change.kind === 'state' });
  };

  constructor(
    private readonly registry: JobSourceRegistry,
    private readonly changes: JobChangesService,
    private readonly aiChanges: AiJobChanges,
    private readonly features: AiFeatureRegistry,
    private readonly jobs: AiJobRepository,
    private readonly events: AiJobEventRepository,
    private readonly queue: AiJobQueueService,
    @Inject(AI_JOBS_PORTS) private readonly ports: AiJobsPorts,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
    this.aiChanges.on(AI_JOB_CHANGED, this.bridge);
  }

  onModuleDestroy(): void {
    this.aiChanges.off(AI_JOB_CHANGED, this.bridge);
  }

  access(user: RequestUser): JobAccess {
    const feature = this.features.get(STORY_GUIDE_FEATURE);
    return { own: feature !== null && mayRun(user, feature), all: managesAiJobs(user) };
  }

  async list(query: SourceListQuery, viewer: JobViewer): Promise<StoryGuideJobRow[]> {
    if (query.view === 'needs-you') return [];
    const rows = await this.jobs.pageForJobs({
      feature: STORY_GUIDE_FEATURE,
      view: query.view,
      owner: query.owner,
      cutoffAt: query.cutoffAt,
      after: query.after,
      typeIndex: query.typeIndex,
      limit: query.limit,
    });
    // The provider's words are for those who manage AI; a reader who asked for the guide sees the reason alone.
    const failed = viewer.access.all ? rows.filter((job) => job.status === 'failed').map((job) => job.id) : [];
    const providerMessages = await this.events.latestFailureProviderMessages(failed);
    const holds = await this.quotaHolds(rows);
    const opensAt = await this.opensAt(rows);
    return rows.map((job) => ({
      nativeId: job.id,
      key: job.key,
      job,
      item: {
        kind: job.kind,
        shape: 'job',
        status: job.status as JobStatus,
        reason: job.reason,
        phase: job.phase,
        done: job.done,
        // A build counts its work once it has planned it.
        total: job.total > 0 ? job.total : null,
        percent: null,
        position: job.status === 'queued' ? job.rank : null,
        requester: job.requestedBy === null ? null : { id: job.requestedBy, name: job.requesterName ?? '' },
        cost: viewer.access.all && job.costMicros !== null ? job.costMicros / 1_000_000 : null,
        createdAt: job.createdAt.toISOString(),
        startedAt: job.startedAt?.toISOString() ?? null,
        pausedAt: job.pausedAt?.toISOString() ?? null,
        finishedAt: job.finishedAt?.toISOString() ?? null,
        extra: extraOf(providerMessages.get(job.id), quotaOf(job, holds), job.status === 'queued' ? opensAt : null),
      },
    }));
  }

  /** One look per set of models: every job waiting on the same connection and model shares it. */
  private async quotaHolds(rows: AiJobPageRow[]): Promise<Map<string, AiQuotaHold | null>> {
    const holds = new Map<string, AiQuotaHold | null>();
    for (const job of rows) {
      if (job.status !== 'paused' || job.reason !== 'quota') continue;
      const key = modelsKey(job.models);
      if (!holds.has(key)) holds.set(key, await this.ports.health.quota(job.feature, job.models ?? {}));
    }
    return holds;
  }

  /** When queued builds may run again; null inside their allowed hours, or with none queued to ask for. */
  private async opensAt(rows: AiJobPageRow[]): Promise<Date | null> {
    if (!rows.some((job) => job.status === 'queued')) return null;
    return dailyHoursOpenAt((await this.ports.settings.get(STORY_GUIDE_FEATURE)).allowedHours);
  }

  async counts(query: SourceCountQuery): Promise<JobCounts> {
    const counts = await this.jobs.countForJobs(STORY_GUIDE_FEATURE, query.owner, query.cutoffAt);
    return { queue: counts.queue, needsYou: 0, failed: counts.failed, running: counts.running, queued: counts.queued, paused: counts.paused };
  }

  async describe(rows: StoryGuideJobRow[], viewer: JobViewer): Promise<Map<string, JobSubject>> {
    return await this.queue.describe(
      rows.map((row) => row.job),
      viewer.user,
    );
  }

  actions(row: StoryGuideJobRow, viewer: JobViewer, now: number): { actions: JobActionKind[]; note: string | null } {
    return { actions: this.queue.allowedActions(row.job, viewer.user, now), note: null };
  }

  async act(action: JobActionKind, nativeIds: string[], viewer: JobViewer): Promise<SourceActionResult[]> {
    const valid = nativeIds.filter((id) => UUID.test(id));
    const results = new Map<string, SourceActionResult>(nativeIds.map((id) => [id, { id, outcome: 'not-found', status: null }]));
    if (valid.length > 0 && !isAiAction(action)) {
      for (const id of valid) results.set(id, { id, outcome: 'refused', status: null });
    } else if (valid.length > 0 && isAiAction(action)) {
      const response = await this.queue.act(viewer.user, action, valid, STORY_GUIDE_FEATURE);
      for (const result of response.results) results.set(result.id, { id: result.id, outcome: result.outcome, status: result.status });
    }
    return nativeIds.map((id) => results.get(id)!);
  }
}
