import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';

import { BookChangesService, type BookChange } from '../../common/book-changes/book-changes.service';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { ScanGateway } from './scan.gateway';
import { ScannerRepository } from './scanner.repository';

/** The first change goes out at once; those that follow within this window go out together. */
export const BOOK_CHANGES_PUSH_MS = 1_000;

/**
 * Tells open web clients that books they can see changed, so what they count from books, such as the
 * smart scopes and the sidebar's authors, is read again. This is the one place that decides who hears
 * about a change. A scan or a bulk edit changes thousands of books, so changes are gathered and pushed
 * once per window.
 */
@Injectable()
export class BookChangesRelay implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(BookChangesRelay.name);
  private readonly bookIds = new Set<number>();
  private readonly libraryIds = new Set<number>();
  private readonly userIds = new Set<number>();
  private everyone = false;
  private lastPushAt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stop: (() => void) | null = null;

  constructor(
    private readonly changes: BookChangesService,
    private readonly scannerRepo: ScannerRepository,
    private readonly gateway: ScanGateway,
  ) {}

  onModuleInit(): void {
    this.stop = this.changes.listen((change) => this.note(change));
  }

  onModuleDestroy(): void {
    this.stop?.();
    this.stop = null;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private note(change: BookChange): void {
    // A client re-reads its counts when it connects, so with nobody connected there is nothing to tell.
    if (!this.gateway.hasClients()) return;
    if ('everyone' in change) this.everyone = true;
    else if ('userId' in change) this.userIds.add(change.userId);
    else if ('libraryIds' in change) for (const libraryId of change.libraryIds) this.libraryIds.add(libraryId);
    else for (const bookId of change.bookIds) this.bookIds.add(bookId);
    if (this.timer) return;
    this.timer = setTimeout(() => void this.push(), Math.max(0, this.lastPushAt + BOOK_CHANGES_PUSH_MS - Date.now()));
    this.timer.unref?.();
  }

  private async push(): Promise<void> {
    this.timer = null;
    this.lastPushAt = Date.now();
    const bookIds = [...this.bookIds];
    const namedLibraryIds = [...this.libraryIds];
    const userIds = [...this.userIds];
    const everyone = this.everyone;
    this.bookIds.clear();
    this.libraryIds.clear();
    this.userIds.clear();
    this.everyone = false;

    if (everyone) {
      this.gateway.emitBooksChanged('everyone');
      return;
    }
    const foundLibraryIds = await this.findLibraryIds(bookIds);
    if (foundLibraryIds === null) {
      this.gateway.emitBooksChanged('everyone');
      return;
    }
    const libraryIds = [...new Set([...namedLibraryIds, ...foundLibraryIds])];
    if (libraryIds.length > 0 || userIds.length > 0) this.gateway.emitBooksChanged({ libraryIds, userIds });
  }

  /** Null when it cannot be told. The push carries no book data, so telling everyone is then safe. */
  private async findLibraryIds(bookIds: number[]): Promise<number[] | null> {
    const startedAt = Date.now();
    try {
      return await this.scannerRepo.findLibraryIdsOfBooks(bookIds);
    } catch (error) {
      this.logger.warn(
        `[book_changes.push] [fail] bookCount=${bookIds.length} durationMs=${Date.now() - startedAt} errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error))}" - library lookup failed, telling everyone`,
      );
      return null;
    }
  }
}
