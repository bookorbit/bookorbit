import { Injectable } from '@nestjs/common';
import { Permission, type BookRequestItem, type OnItsWayWidgetData } from '@bookorbit/types';

import type { RequestUser } from '../../common/types/request-user';
import { BookCoverStore } from '../book-cover-store/book-cover-store.service';
import { BookRequestService } from '../book-request/book-request.service';
import { LibraryService } from '../library/library.service';
import { ReadingAttemptEventsService } from '../user-book-status/reading-attempt-events.service';
import { DashboardBookWidgetRepository } from './dashboard-book-widget.repository';
import { DashboardWidgetSource } from './dashboard-widget-source';

const INCOMING_SHOWN = 3;
/** How long a book that arrived stays up, so the reader sees that it did. */
const ARRIVED_DAYS = 3;

/** The reader's own requests on their way in, and the ones that just arrived. */
@Injectable()
export class DashboardIncomingService extends DashboardWidgetSource {
  constructor(
    private readonly repository: DashboardBookWidgetRepository,
    private readonly requests: BookRequestService,
    libraryService: LibraryService,
    readingAttemptEvents: ReadingAttemptEventsService,
    coverStore: BookCoverStore,
  ) {
    super(libraryService, readingAttemptEvents, coverStore);
  }

  async getOnItsWay(user: RequestUser): Promise<OnItsWayWidgetData> {
    if (!user.isSuperuser && !user.permissions.includes(Permission.BookRequestAccess)) return { books: [], total: 0 };

    const list = { page: 1, limit: INCOMING_SHOWN } as const;
    const [finished, moving, waiting] = await Promise.all([
      this.requests.listMine({ ...list, view: 'finished' }, user),
      this.requests.listMine({ ...list, view: 'in_progress' }, user),
      this.requests.listMine({ ...list, view: 'needs_action' }, user),
    ]);

    const scope = {
      userId: user.id,
      libraryIds: await this.libraryService.findAccessibleLibraryIds(user),
      contentFilters: this.getContentFilters(user),
    };
    const matched = await this.repository.getBooks(
      scope,
      finished.items.flatMap((item) => item.matchedBookId ?? []),
    );
    const since = Date.now() - ARRIVED_DAYS * 86_400_000;
    const arrived = finished.items.filter((item) => {
      const row = item.matchedBookId === null ? undefined : matched.get(item.matchedBookId);
      return (
        row !== undefined &&
        arrivedAt(item, row.addedAt) >= since &&
        (row.status === null || row.status === 'unread' || row.status === 'want_to_read')
      );
    });

    const items = [...arrived, ...moving.items, ...waiting.items];
    const covers = await this.coverStore.versionsFor(arrived.map((item) => item.matchedBookId!));
    return {
      total: arrived.length + moving.total + waiting.total,
      books: items.slice(0, INCOMING_SHOWN).map((item) => {
        const book = item.matchedBookId === null ? undefined : matched.get(item.matchedBookId)?.book;
        const coverVersion = book && covers.get(book.bookId);
        return {
          requestId: item.id,
          title: item.title,
          authors: item.authors,
          mediaKind: item.mediaKind,
          coverUrl: item.coverUrl,
          status: item.status,
          downloadProgress: item.status === 'downloading' ? (item.download?.progressPercent ?? null) : null,
          book: book ? { ...book, ...(coverVersion === undefined ? {} : { coverVersion }) } : null,
        };
      }),
    };
  }
}

/** When a request's files landed; the book's own date for one fulfilled without a download. */
function arrivedAt(item: BookRequestItem, addedAt: Date): number {
  return item.download?.importedAt ? Date.parse(item.download.importedAt) : addedAt.getTime();
}
