import { Injectable, Logger } from '@nestjs/common';

/**
 * Something a book query can filter on changed, said by whom it can matter to:
 * - `bookIds`: the books themselves changed, so everyone who can see them.
 * - `libraryIds`: books moved between these libraries or left one, so everyone who can see any of them.
 * - `userId`: one reader's own view changed, such as a status, a rating or a private collection.
 * - `everyone`: too broad to name books, such as an author's gender or every metadata score.
 */
export type BookChange = { bookIds: readonly number[] } | { libraryIds: readonly number[] } | { userId: number } | { everyone: true };

export type BookChangeListener = (change: BookChange) => void;

/**
 * Where a module says it changed books, once the write has committed. Metadata writers do not call
 * this themselves: re-scoring the book, which ends every such write, announces it. Reading status,
 * ratings, progress, scans and deletes have events of their own, which arrive here through
 * `BookChangesEventListener`. In process only, like the job changes.
 */
@Injectable()
export class BookChangesService {
  private readonly logger = new Logger(BookChangesService.name);
  private readonly listeners = new Set<BookChangeListener>();

  notify(change: BookChange): void {
    for (const listener of this.listeners) {
      try {
        listener(change);
      } catch (error) {
        // A listener must never fail the write that has already happened.
        this.logger.warn(`[book_changes.notify] [fail] errorClass=${error instanceof Error ? error.name : 'Error'} - listener threw`);
      }
    }
  }

  /** Hears every change until the returned function is called. */
  listen(listener: BookChangeListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
