import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { realpath, stat } from 'node:fs/promises';

import { APP_SETTING_KEYS } from '../../common/constants/app-settings.constants';
import { mapWithConcurrency } from '../../common/utils/batch.utils';
import { isInsideRoot } from '../../common/utils/file-move.utils';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { AppSettingsService } from '../app-settings/app-settings.service';
import { buildEpubMediaOverlayPlaylistFromFile } from '../reader/epub/epub-media-overlay';
import { BookRepository } from './book.repository';

const EVENT = 'book.epub_media_overlay_backfill';
const BATCH_SIZE = 100;
const CONCURRENCY = 4;
const SHUTDOWN_WAIT_MS = 5_000;

type Candidate = Awaited<ReturnType<BookRepository['findMediaOverlayRecheckCandidates']>>[number];

@Injectable()
export class EpubMediaOverlayBackfillService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(EpubMediaOverlayBackfillService.name);
  private running: Promise<void> | null = null;
  private stopping = false;

  constructor(
    private readonly books: BookRepository,
    private readonly settings: AppSettingsService,
  ) {}

  onApplicationBootstrap(): void {
    void this.runOnce();
  }

  async onModuleDestroy(): Promise<void> {
    this.stopping = true;
    if (this.running) await Promise.race([this.running, new Promise((resolve) => setTimeout(resolve, SHUTDOWN_WAIT_MS).unref())]);
  }

  runOnce(): Promise<void> {
    this.running ??= this.run().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async run(): Promise<void> {
    const startedAt = Date.now();
    const key = APP_SETTING_KEYS.EPUB_OVERLAY_AUDIO_RECHECK_BEFORE;
    let checked = 0;
    let corrected = 0;
    let deferred = 0;
    try {
      const stored = await this.settings.getValue(key);
      const before = new Date(stored ?? startedAt);
      // Retain the cutoff across restarts so successful checks are not repeated when a mount was offline.
      if (!stored) await this.settings.setValue(key, before.toISOString());
      let batch = await this.books.findMediaOverlayRecheckCandidates(before, 0, BATCH_SIZE);
      if (batch.length === 0 || this.stopping) return;

      this.logger.log(`[${EVENT}] [start] checkedBefore=${before.toISOString()} batchSize=${BATCH_SIZE} - checking previously indexed narration`);
      while (batch.length > 0 && !this.stopping) {
        const outcomes = await mapWithConcurrency(batch, CONCURRENCY, (file) => this.recheck(file, before));
        for (const outcome of outcomes) {
          if (outcome === 'deferred') deferred++;
          else checked++;
          if (outcome === 'corrected') corrected++;
        }
        if (this.stopping) break;
        batch = await this.books.findMediaOverlayRecheckCandidates(before, batch.at(-1)!.id, BATCH_SIZE);
      }
      this.logger.log(
        `[${EVENT}] [end] durationMs=${Date.now() - startedAt} checked=${checked} corrected=${corrected} deferred=${deferred} stopping=${this.stopping} - finished checking narration`,
      );
    } catch (error) {
      this.logFailure(startedAt, error);
    }
  }

  private async recheck(file: Candidate, before: Date): Promise<'checked' | 'corrected' | 'deferred'> {
    if (this.stopping) return 'deferred';
    const startedAt = Date.now();
    try {
      const [root, path] = await Promise.all([realpath(file.rootPath), realpath(file.absolutePath)]);
      if (!isInsideRoot(root, path)) return 'deferred';
      const original = await stat(path);
      if (!original.isFile()) return 'deferred';

      const playlist = await buildEpubMediaOverlayPlaylistFromFile(path, 0, file.id);
      const [current, currentPath] = await Promise.all([stat(path), realpath(file.absolutePath)]);
      if (
        currentPath !== path ||
        original.ino !== current.ino ||
        original.dev !== current.dev ||
        original.size !== current.size ||
        original.mtimeMs !== current.mtimeMs ||
        original.ctimeMs !== current.ctimeMs
      ) {
        return 'deferred';
      }

      const available = playlist.items.length > 0;
      const saved = await this.books.recordMediaOverlayRecheck(file, before, {
        available,
        durationSeconds: available ? playlist.durationSeconds : null,
        incompleteAudio: !available || playlist.resources.some(({ size }) => size === 0),
      });
      if (!saved) return 'deferred';
      return available ? 'checked' : 'corrected';
    } catch (error) {
      this.logFailure(startedAt, error, file.id);
      return 'deferred';
    }
  }

  private logFailure(startedAt: number, error: unknown, fileId?: number): void {
    const errorClass = error instanceof Error ? error.constructor.name : 'UnknownError';
    const message = sanitizeLogValue(error instanceof Error ? error.message : String(error));
    const file = fileId === undefined ? '' : ` fileId=${fileId}`;
    this.logger.warn(
      `[${EVENT}] [fail]${file} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${message}" - narration recheck deferred`,
    );
  }
}
