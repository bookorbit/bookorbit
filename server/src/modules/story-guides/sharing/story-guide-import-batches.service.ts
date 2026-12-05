import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { NotificationType, type StoryGuideImportStatus } from '@bookorbit/types';

import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { JobChangesService } from '../../jobs/job-changes.service';
import { NotificationService } from '../../notification/notification.service';
import { StoryGuidesRepository } from '../story-guides.repository';
import { StoryGuideSharingRepository } from './story-guide-sharing.repository';

/** A little more than the repository waits for a batch whose files stopped coming. */
const QUIET_CHECK = 5 * 60_000 + 5_000;
/** Whoever sent files that were all checked this soon is still looking at them. */
const STILL_WATCHING = 20_000;
export const STORY_GUIDE_IMPORTS_URL = '/jobs/imported-guides';

/** A guide that had waited for its book, and what came of it when the book was there. */
export interface ArrivedGuide {
  userId: number;
  bookId: number;
  status: StoryGuideImportStatus;
  since: Date;
}

type Counts = Record<'total' | 'attached' | 'choose' | 'waiting' | 'refused', number>;

/**
 * Files sent together: how far they are, and telling whoever sent them once, when they are all checked.
 * Accounts store no locale, so the title and message are an English fallback that the web client words anew.
 */
@Injectable()
export class StoryGuideImportBatches implements OnModuleDestroy {
  private readonly logger = new Logger(StoryGuideImportBatches.name);
  private quiet: NodeJS.Timeout | null = null;

  constructor(
    private readonly repository: StoryGuideSharingRepository,
    private readonly jobs: JobChangesService,
    private readonly notifications: NotificationService,
    private readonly books: StoryGuidesRepository,
  ) {}

  onModuleDestroy(): void {
    if (this.quiet) clearTimeout(this.quiet);
  }

  /** Counts a file. False when its batch was stopped, is over or is somebody else's. */
  async receive(id: string, userId: number, files: number): Promise<boolean> {
    if (!(await this.repository.receive(id, userId, files))) return false;
    this.changed(userId);
    if (this.quiet) clearTimeout(this.quiet);
    this.quiet = setTimeout(() => {
      this.quiet = null;
      void this.finish();
    }, QUIET_CHECK);
    this.quiet.unref?.();
    return true;
  }

  /** Says that an account's imports are not as they were, for its open pages. */
  changed(userId: number): void {
    this.jobs.notify({ type: 'story-guide-import', ownerId: userId, state: true });
  }

  /** Ends batches with nothing left to come or to check. */
  async finish(): Promise<void> {
    try {
      for (const { id, userId, createdAt } of await this.repository.finishBatches()) {
        this.changed(userId);
        const counts = countsOf(await this.repository.countBatch(id));
        this.logger.log(
          `[story_guide_import.batch] [end] batchId=${id} userId=${userId} total=${counts.total} attached=${counts.attached} choose=${counts.choose} waiting=${counts.waiting} refused=${counts.refused} durationMs=${Date.now() - createdAt.getTime()} - imported files checked`,
        );
        if (counts.total > 0 && Date.now() - createdAt.getTime() >= STILL_WATCHING) await this.tell(userId, counts, false);
      }
    } catch (error) {
      // The next file checked, or the hourly look, ends them.
      this.failed('batch', error);
    }
  }

  /** Stops a batch, anybody's with null. False when it is over already. */
  async stop(id: string, userId: number | null): Promise<boolean> {
    const stopped = await this.repository.stopBatch(id, userId);
    if (!stopped) return false;
    this.logger.log(`[story_guide_import.stop] [end] batchId=${id} userId=${stopped.userId} removed=${stopped.removed} - importing files stopped`);
    this.changed(stopped.userId);
    return true;
  }

  /** Tells each account about guides that found their book long after they were imported. */
  async arrived(guides: readonly ArrivedGuide[]): Promise<void> {
    const byUser = new Map<number, ArrivedGuide[]>();
    for (const guide of guides) byUser.set(guide.userId, [...(byUser.get(guide.userId) ?? []), guide]);
    for (const [userId, own] of byUser) {
      const attached = own.filter((guide) => guide.status === 'attached');
      if (own.length === 1 && attached.length === 1) {
        const [{ bookId, since }] = attached;
        const title = (await this.books.titles([bookId])).get(bookId) ?? null;
        await this.send({
          type: NotificationType.StoryGuideReady,
          title: `Story guide ready: ${title ?? 'Untitled book'}`,
          actionUrl: `/book/${bookId}`,
          meta: { bookId, bookTitle: title, kind: 'import', since: since.toISOString() },
          scope: { kind: 'user', userId },
        });
        continue;
      }
      const choose = own.filter((guide) => guide.status === 'choose').length;
      if (attached.length + choose > 0)
        await this.tell(userId, { total: attached.length + choose, attached: attached.length, choose, waiting: 0, refused: 0 }, true);
    }
  }

  private async tell(userId: number, counts: Counts, arrived: boolean): Promise<void> {
    const parts = [
      [counts.attached, 'added'],
      [counts.choose, 'to choose between'],
      [counts.waiting, 'waiting for their book'],
      [counts.refused, "can't be used"],
    ] as const;
    await this.send({
      type: counts.choose > 0 ? NotificationType.StoryGuidesImportedNeedsReview : NotificationType.StoryGuidesImported,
      title: arrived ? 'Books arrived for imported story guides' : `Story guides imported: ${counts.total}`,
      message: `${
        parts
          .filter(([count]) => count > 0)
          .map(([count, what]) => `${count} ${what}`)
          .join(', ') || 'Nothing new'
      }.`,
      actionUrl: STORY_GUIDE_IMPORTS_URL,
      meta: { ...counts, arrived },
      scope: { kind: 'user', userId },
    });
  }

  private async send(payload: Parameters<NotificationService['notify']>[0]): Promise<void> {
    await this.notifications.notify(payload).catch((error: unknown) => this.failed('notify', error));
  }

  private failed(step: string, error: unknown): void {
    this.logger.warn(
      `[story_guide_import.${step}] [fail] errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error)).slice(0, 200)}" - step failed`,
    );
  }
}

function countsOf(rows: Map<StoryGuideImportStatus, number>): Counts {
  const of = (status: StoryGuideImportStatus) => rows.get(status) ?? 0;
  return {
    total: [...rows.values()].reduce((total, count) => total + count, 0),
    attached: of('attached'),
    choose: of('choose'),
    waiting: of('waiting'),
    refused: of('refused'),
  };
}
