import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';

import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { AppSettingsService } from '../app-settings/app-settings.service';
import { BookRequestRepository } from './book-request.repository';

const KEY = 'book_requesters_backfilled';
const BATCH_SIZE = 500;

@Injectable()
export class BookRequesterBackfillService implements OnApplicationBootstrap {
  private readonly logger = new Logger(BookRequesterBackfillService.name);

  constructor(
    private readonly requests: BookRequestRepository,
    private readonly settings: AppSettingsService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    const startedAt = Date.now();
    let batches = 0;
    try {
      if ((await this.settings.getValue(KEY)) === 'true') return;
      this.logger.log('[book_request.requester_backfill] [start] - requester backfill started');
      let cursor = 0;
      for (;;) {
        const next = await this.requests.backfillRequesters(cursor, BATCH_SIZE);
        if (next === null) break;
        cursor = next;
        batches++;
      }
      await this.settings.setValue(KEY, 'true');
      this.logger.log(
        `[book_request.requester_backfill] [end] durationMs=${Date.now() - startedAt} batches=${batches} - requester backfill completed`,
      );
    } catch (error) {
      const errorClass = error instanceof Error ? error.constructor.name : 'UnknownError';
      const message = sanitizeLogValue(error instanceof Error ? error.message : String(error));
      this.logger.error(
        `[book_request.requester_backfill] [fail] durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${message}" - requester backfill failed`,
      );
      throw error;
    }
  }
}
