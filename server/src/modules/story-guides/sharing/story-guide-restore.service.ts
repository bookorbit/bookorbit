import { Injectable, Logger } from '@nestjs/common';
import { AuditAction, AuditResource, type StoryGuideStatus } from '@bookorbit/types';

import type { RequestUser } from '../../../common/types/request-user';
import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { AuditService } from '../../audit/audit.service';
import { StoryGuidesService } from '../story-guides.service';
import { StoryGuideSwaps } from './story-guide-swaps.service';

/** Undoes an import for a book, or undoes that. */
@Injectable()
export class StoryGuideRestoreService {
  private readonly logger = new Logger(StoryGuideRestoreService.name);

  constructor(
    private readonly guides: StoryGuidesService,
    private readonly swaps: StoryGuideSwaps,
    private readonly audit: AuditService,
  ) {}

  async restore(
    bookId: number,
    fileId: number | undefined,
    tag: string,
    user: RequestUser,
  ): Promise<{ building: boolean; status: StoryGuideStatus }> {
    const place = await this.guides.place(bookId, fileId, user);
    const result = place?.key ? await this.swaps.restore(place.key, tag, user.id) : 'gone';
    if (result === 'restored') {
      this.logger.log(`[story_guide_restore] [end] bookId=${bookId} userId=${user.id} textKey=${place!.key} - replaced guide put back`);
      await this.audit
        .record({
          userId: user.id,
          actorUsername: user.username,
          action: AuditAction.StoryGuideRestore,
          resource: AuditResource.Book,
          resourceId: bookId,
          description: `Put back the story guide of book #${bookId} that an import replaced`,
          meta: { fileId: place!.lead.id },
        })
        .catch((error: unknown) =>
          this.logger.warn(
            `[story_guide_restore] [fail] bookId=${bookId} errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error)).slice(0, 200)}" - audit entry not written`,
          ),
        );
    }
    const { status } = await this.guides.status(bookId, fileId, user);
    return { building: result === 'building', status };
  }
}
