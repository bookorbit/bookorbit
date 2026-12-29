import { createHash } from 'node:crypto';
import { ForbiddenException, Module, NotFoundException, type OnModuleInit } from '@nestjs/common';

import type { RequestUser } from '../../common/types/request-user';
import { BookModule } from '../book/book.module';
import type { BulkRunHandler } from '../bulk-runs/bulk-run-handler';
import { BulkRunHandlerRegistry } from '../bulk-runs/bulk-run-handler.registry';
import { BulkRunsModule } from '../bulk-runs/bulk-runs.module';
import { ReadAloudModule } from '../read-aloud/read-aloud.module';
import { ReadAloudService } from '../read-aloud/read-aloud.service';
import { StoryGuidesModule } from '../story-guides/story-guides.module';
import { StoryGuidesService } from '../story-guides/story-guides.service';
import { UserPreferencesModule } from '../user-preferences/user-preferences.module';
import { BookGenerationController } from './book-generation.controller';

function jobIdFor(runId: string, bookId: number): string {
  // A restart between inserting a job and recording the item must count the original job.
  const hash = createHash('sha256').update(`${runId}:${bookId}`).digest();
  // Read-aloud job routes accept the version 4 layout.
  const version = (hash[6]! & 0x0f) | 0x40;
  const variant = (hash[8]! & 0x3f) | 0x80;
  hash.writeUInt8(version, 6);
  hash.writeUInt8(variant, 8);
  return [
    hash.toString('hex', 0, 4),
    hash.toString('hex', 4, 6),
    hash.toString('hex', 6, 8),
    hash.toString('hex', 8, 10),
    hash.toString('hex', 10, 16),
  ].join('-');
}

function generationHandler(
  kind: BulkRunHandler['kind'],
  queue: (bookId: number, jobId: string, options: Record<string, unknown>, actor: RequestUser) => Promise<string | null>,
  prepare?: () => Promise<void>,
): BulkRunHandler<null> {
  return {
    kind,
    async prepare() {
      await prepare?.();
      return { state: null };
    },
    async processItem(bookId, { run, actor }) {
      try {
        const reason = await queue(bookId, jobIdFor(run.id, bookId), run.options, actor);
        return reason ? { outcome: 'skipped', code: reason } : { outcome: 'succeeded' };
      } catch (error) {
        if (error instanceof NotFoundException || error instanceof ForbiddenException) return { outcome: 'skipped', code: 'unavailable-book' };
        throw error;
      }
    },
    finish: () => Promise.resolve(),
    doneEvent: ({ succeeded, skipped, failed }) => ({ done: true, queued: succeeded, skipped, failed }),
  };
}

@Module({
  imports: [BookModule, BulkRunsModule, ReadAloudModule, StoryGuidesModule, UserPreferencesModule],
  controllers: [BookGenerationController],
})
export class BookGenerationModule implements OnModuleInit {
  constructor(
    private readonly handlers: BulkRunHandlerRegistry,
    private readonly readAloud: ReadAloudService,
    private readonly storyGuides: StoryGuidesService,
  ) {}

  onModuleInit(): void {
    this.handlers.register(
      generationHandler(
        'book-read-aloud',
        (bookId, jobId, options, actor) =>
          this.readAloud.queueBatchItem(
            bookId,
            jobId,
            {
              language: typeof options.language === 'string' ? options.language : undefined,
              fallbackLanguage: typeof options.fallbackLanguage === 'string' ? options.fallbackLanguage : undefined,
              granularity: options.granularity === 'word' ? 'word' : 'sentence',
              output: options.output === 'sync_only' ? 'sync_only' : 'read_along',
            },
            actor,
          ),
        () => this.readAloud.refreshWorkerHealth(),
      ),
    );
    this.handlers.register(
      generationHandler('book-story-guide', (bookId, jobId, _options, actor) => this.storyGuides.queueBatchItem(bookId, jobId, actor)),
    );
  }
}
