import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';

import { BookChangesService } from '../../common/book-changes/book-changes.service';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { BookSortTitleRepository } from './book-sort-title.repository';

const BATCH_SIZE = 500;
const SHUTDOWN_WAIT_MS = 5_000;

@Injectable()
export class BookSortTitleBackfillService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(BookSortTitleBackfillService.name);
  private running: Promise<void> | null = null;
  private stopping = false;

  constructor(
    private readonly repository: BookSortTitleRepository,
    private readonly bookChanges: BookChangesService,
  ) {}

  onApplicationBootstrap(): void {
    void this.run();
  }

  async onModuleDestroy(): Promise<void> {
    this.stopping = true;
    if (this.running) await Promise.race([this.running, new Promise((resolve) => setTimeout(resolve, SHUTDOWN_WAIT_MS).unref())]);
  }

  run(): Promise<void> {
    this.running ??= this.execute().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async execute(): Promise<void> {
    if (this.stopping) return;
    const event = 'book.sort_title_backfill';
    const startedAt = Date.now();
    let books = 0;
    let series = 0;
    try {
      await this.repository.withBackfillBatches(async (batches) => {
        if (this.stopping) return;
        this.logger.log(`[${event}] [start] batchSize=${BATCH_SIZE} - sort title backfill started`);

        let afterBookId = 0;
        while (!this.stopping) {
          const batch = await batches.books(afterBookId, BATCH_SIZE);
          if (batch.lastBookId === null) break;
          afterBookId = batch.lastBookId;
          books += batch.written;
          await yieldToEventLoop();
        }

        let afterSeriesId = 0;
        while (!this.stopping) {
          const batch = await batches.series(afterSeriesId, BATCH_SIZE);
          if (batch.lastSeriesId === null) break;
          afterSeriesId = batch.lastSeriesId;
          series += batch.written;
          await yieldToEventLoop();
        }

        this.logger.log(
          `[${event}] [end] durationMs=${Date.now() - startedAt} books=${books} series=${series} stopping=${this.stopping} - sort title backfill completed`,
        );
      });
    } catch (err) {
      const errorClass = err instanceof Error ? err.name : 'Error';
      const errorMessage = sanitizeLogValue(err instanceof Error ? err.message : String(err));
      this.logger.warn(
        `[${event}] [fail] durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${errorMessage}" - sort title backfill failed; it resumes at the next start`,
      );
    } finally {
      if (books + series > 0) this.bookChanges.notify({ everyone: true });
    }
  }
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}
