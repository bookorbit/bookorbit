import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { Permission, type JobActionKind, type JobCounts, type JobSubject } from '@bookorbit/types';

import type { RequestUser } from '../../../common/types/request-user';
import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { compareJobPositions } from '../../jobs/job-keyset';
import type { JobAccess, JobSource, JobViewer, SourceActionResult, SourceCountQuery, SourceListQuery, SourceRow } from '../../jobs/job-source';
import { JobSourceRegistry } from '../../jobs/job-source.registry';
import { StoryGuideImportBatches, STORY_GUIDE_IMPORTS_URL } from './story-guide-import-batches.service';
import { StoryGuideSharingRepository } from './story-guide-sharing.repository';

const BATCH_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DECIDE = 'decide-';

export interface StoryGuideImportJobRow extends SourceRow {
  ownerId: number;
}

/**
 * Imported story guides in the Jobs area: files sent together while they are checked, and one row for
 * each account with guides to choose between. What came of the files is on their own page, so nothing
 * reaches Failed or History.
 */
@Injectable()
export class StoryGuideImportJobSource implements JobSource<StoryGuideImportJobRow>, OnModuleInit {
  readonly type = 'story-guide-import' as const;
  readonly failedWindowMs = 0;
  private readonly logger = new Logger(StoryGuideImportJobSource.name);

  constructor(
    private readonly registry: JobSourceRegistry,
    private readonly repository: StoryGuideSharingRepository,
    private readonly batches: StoryGuideImportBatches,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  access(user: RequestUser): JobAccess {
    return {
      own: user.active && (user.isSuperuser || user.permissions.includes(Permission.LibraryGenerateStoryGuide)),
      all: user.active && (user.isSuperuser || user.permissions.includes(Permission.ManageAppSettings)),
    };
  }

  async list(query: SourceListQuery): Promise<StoryGuideImportJobRow[]> {
    if ((query.view !== 'queue' && query.view !== 'needs-you') || query.limit <= 0) return [];
    const { view, after, typeIndex } = query;
    const rows = view === 'queue' ? await this.running(query.owner?.id ?? null) : await this.toDecide(query.owner?.id ?? null);
    const place = (row: StoryGuideImportJobRow) => ({ ...row.key, typeIndex });
    return rows
      .filter((row) => after === null || compareJobPositions(view, place(row), after) > 0)
      .sort((a, b) => compareJobPositions(view, place(a), place(b)))
      .slice(0, query.limit);
  }

  async counts(query: SourceCountQuery): Promise<JobCounts> {
    const owner = query.owner?.id ?? null;
    const [open, toDecide] = await Promise.all([this.repository.openBatches(owner), this.repository.toDecide(owner)]);
    return { queue: open.length, needsYou: toDecide.length, failed: 0, running: open.length, queued: 0, paused: 0 };
  }

  describe(rows: StoryGuideImportJobRow[], viewer: JobViewer): Promise<Map<string, JobSubject>> {
    return Promise.resolve(
      new Map(
        rows.map((row) => [
          row.nativeId,
          { label: null, byline: null, url: row.ownerId === viewer.user.id ? STORY_GUIDE_IMPORTS_URL : null, image: null },
        ]),
      ),
    );
  }

  actions(row: StoryGuideImportJobRow, viewer: JobViewer): { actions: JobActionKind[]; note: string | null } {
    const stops = row.item.status === 'running' && (row.ownerId === viewer.user.id || viewer.access.all);
    return { actions: stops ? ['cancel'] : [], note: null };
  }

  async act(action: JobActionKind, nativeIds: string[], viewer: JobViewer): Promise<SourceActionResult[]> {
    const results = new Map<string, SourceActionResult>();
    for (const id of new Set(nativeIds)) results.set(id, await this.actOn(action, id, viewer));
    return nativeIds.map((id) => results.get(id)!);
  }

  private async actOn(action: JobActionKind, id: string, viewer: JobViewer): Promise<SourceActionResult> {
    if (action !== 'cancel' || !BATCH_ID.test(id)) return { id, outcome: id.startsWith(DECIDE) ? 'skipped' : 'not-found', status: null };
    try {
      const stopped = await this.batches.stop(id, viewer.access.all ? null : viewer.user.id);
      return stopped ? { id, outcome: 'done', status: 'cancelled' } : { id, outcome: 'not-found', status: null };
    } catch (error) {
      this.logger.warn(
        `[story_guide_import.jobs_action] [fail] batchId=${id} action=${action} errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error))}" - job action failed`,
      );
      return { id, outcome: 'error', status: null };
    }
  }

  private async running(owner: number | null): Promise<StoryGuideImportJobRow[]> {
    return (await this.repository.openBatches(owner)).map((batch) => ({
      nativeId: batch.id,
      ownerId: batch.userId,
      key: { prefix: [0, 0], suffix: [batch.createdAt.getTime() * 1000], id: batch.id },
      item: {
        ...BLANK,
        shape: 'job',
        status: 'running',
        done: Math.max(0, batch.received - batch.checking),
        total: Math.max(batch.files, batch.received),
        requester: { id: batch.userId, name: batch.userName },
        createdAt: batch.createdAt.toISOString(),
        startedAt: batch.createdAt.toISOString(),
        extra: null,
      },
    }));
  }

  private async toDecide(owner: number | null): Promise<StoryGuideImportJobRow[]> {
    return (await this.repository.toDecide(owner)).map(({ userId, userName, count, since }) => ({
      nativeId: `${DECIDE}${userId}`,
      ownerId: userId,
      key: { prefix: [since], suffix: [], id: `${DECIDE}${userId}` },
      item: {
        ...BLANK,
        shape: 'queue',
        status: 'needs-you',
        done: null,
        total: null,
        requester: { id: userId, name: userName },
        createdAt: new Date(Math.floor(since / 1000)).toISOString(),
        startedAt: null,
        extra: { review: count },
      },
    }));
  }
}

const BLANK = { kind: null, reason: null, phase: null, percent: null, position: null, cost: null, pausedAt: null, finishedAt: null };
