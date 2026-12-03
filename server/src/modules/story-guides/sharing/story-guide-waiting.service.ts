import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';

import { BookChangesService } from '../../../common/book-changes/book-changes.service';
import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { UserService } from '../../user/user.service';
import { SKETCH_MIN_SHARED } from '../print/print-rules';
import { StoryTextService } from '../story-text.service';
import { GuideBookFinder } from './guide-book-finder.service';
import { StoryGuideImportChecks } from './story-guide-import-checks.service';
import { StoryGuideSharingRepository, type WaitingGuide } from './story-guide-sharing.repository';

/** A scan changes books for a while: one look after it, and one now and then during a long one. */
const LOOK_AFTER = 60_000;
const LOOK_EVERY = 5 * 60_000;

/**
 * Notices when a book may have arrived that an imported guide waits for: by its name, when books were
 * added or changed, and by its text, when one was read. The guide is then looked at at once. What
 * this misses is found by the look every waiting guide gets once a day.
 */
@Injectable()
export class StoryGuideWaiting implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(StoryGuideWaiting.name);
  private readonly stops: (() => void)[] = [];
  private timer: NodeJS.Timeout | null = null;
  private lookedAt = 0;

  constructor(
    private readonly repository: StoryGuideSharingRepository,
    private readonly finder: GuideBookFinder,
    private readonly checks: StoryGuideImportChecks,
    private readonly texts: StoryTextService,
    private readonly users: UserService,
    private readonly changes: BookChangesService,
  ) {}

  onModuleInit(): void {
    this.stops.push(
      this.changes.listen((change) => {
        // A reader's own status or rating brings no book.
        if (!('userId' in change)) this.soon();
      }),
      this.texts.onSaved(async ({ sketch }) => {
        if (sketch?.length) await this.lookAgain(await this.repository.waitingLike(sketch, SKETCH_MIN_SHARED));
      }),
    );
  }

  onModuleDestroy(): void {
    for (const stop of this.stops) stop();
    if (this.timer) clearTimeout(this.timer);
  }

  /** Looks for books called like the ones that are waited for. Public for the timer and for tests. */
  async look(): Promise<number> {
    this.lookedAt = Date.now();
    const byUser = new Map<number, WaitingGuide[]>();
    for (const guide of await this.repository.waiting()) byUser.set(guide.userId, [...(byUser.get(guide.userId) ?? []), guide]);
    let found = 0;
    for (const [userId, guides] of byUser) {
      const user = await this.users.findByIdWithPermissions(userId);
      if (!user) continue;
      const books = await this.finder.findNamed(
        guides.map(({ hints }) => hints),
        user,
      );
      found += await this.lookAgain(guides.filter((guide, at) => books[at].some((bookId) => !wasTried(guide, bookId))).map(({ id }) => id));
    }
    return found;
  }

  private soon(): void {
    if (this.timer) return;
    this.timer = setTimeout(
      () => {
        this.timer = null;
        void this.look().catch((error: unknown) =>
          this.logger.warn(
            `[story_guide_import.look] [fail] errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error)).slice(0, 200)}" - looking for books that guides wait for failed`,
          ),
        );
      },
      Math.max(LOOK_AFTER, this.lookedAt + LOOK_EVERY - Date.now()),
    );
    this.timer.unref?.();
  }

  private async lookAgain(ids: readonly number[]): Promise<number> {
    const found = await this.repository.lookAgain(ids);
    if (found > 0) {
      this.finder.forget();
      this.checks.wake();
    }
    return found;
  }
}

/** Another version of the book's file is found by the daily look, or when it is read. */
function wasTried({ tried }: WaitingGuide, bookId: number): boolean {
  return tried.some((version) => version.startsWith(`${bookId}:`));
}
