import { Injectable, type OnModuleInit } from '@nestjs/common';

import { BookChangesService } from '../../common/book-changes/book-changes.service';
import type { BulkRunRow } from '../../db/schema';
import type { BulkItemOutcome, BulkRunHandler, BulkRunItemContext } from '../bulk-runs/bulk-run-handler';
import { BulkRunHandlerRegistry } from '../bulk-runs/bulk-run-handler.registry';
import { BookSortTitleService } from './book-sort-title.service';

/**
 * Bulk Reset sort titles: each manually edited Sort Title returns to automatic. Every visited book
 * gets an event so progress moves for the many books with nothing to reset; the final `processed`
 * counts every visited book, with `reset` and `unchanged` beside it and `failed` for any other.
 */
@Injectable()
export class BookResetSortTitleBulkHandler implements BulkRunHandler<null>, OnModuleInit {
  readonly kind = 'book-reset-sort-title' as const;

  constructor(
    private readonly registry: BulkRunHandlerRegistry,
    private readonly sortTitles: BookSortTitleService,
    private readonly bookChanges: BookChangesService,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  prepare(): Promise<{ state: null }> {
    return Promise.resolve({ state: null });
  }

  async processItem(id: number, { actor }: BulkRunItemContext<null>): Promise<BulkItemOutcome> {
    const item = await this.sortTitles.resetSortTitleBulkItem(id, actor);
    switch (item.status) {
      case 'reset':
        return { outcome: 'succeeded', stats: { reset: 1 }, event: { bookId: id, reset: true } };
      case 'unchanged':
        return { outcome: 'skipped', code: 'no-manual-sort-title', stats: { unchanged: 1 }, event: { bookId: id, reset: false } };
      case 'skipped':
        return { outcome: 'skipped', code: item.code, event: { bookId: id, reset: false } };
    }
  }

  finish(): Promise<void> {
    // Reset values change the order of every listing that can show these books, so cached jump rails must drop.
    this.bookChanges.notify({ everyone: true });
    return Promise.resolve();
  }

  doneEvent(run: BulkRunRow): object {
    const unchanged = run.stats.unchanged ?? 0;
    return {
      done: true,
      processed: run.processed,
      reset: run.stats.reset ?? 0,
      unchanged,
      failed: run.failed + Math.max(0, run.skipped - unchanged),
    };
  }
}
