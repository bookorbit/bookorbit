import { EMPTY_CONTENT_FILTER_RULES, Permission } from '@bookorbit/types';

import type { RequestUser } from '../../common/types/request-user';
import { ReadingAttemptEventsService } from '../user-book-status/reading-attempt-events.service';
import { DashboardIncomingService } from './dashboard-incoming.service';

const user = (permissions: Permission[] = [Permission.BookRequestAccess]) =>
  ({ id: 42, isSuperuser: false, settings: {}, permissions, contentFilters: EMPTY_CONTENT_FILTER_RULES }) as unknown as RequestUser;

const request = (id: number, overrides: object = {}) => ({
  id,
  title: `Request ${id}`,
  authors: ['Writer'],
  mediaKind: 'ebook',
  coverUrl: null,
  status: 'searching',
  matchedBookId: null,
  download: null,
  ...overrides,
});

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);

function makeService(views: Partial<Record<'finished' | 'in_progress' | 'needs_action', unknown[]>>, books: Map<number, unknown> = new Map()) {
  const requests = {
    listMine: vi.fn(({ view }: { view: keyof typeof views }) => Promise.resolve({ items: views[view] ?? [], total: views[view]?.length ?? 0 })),
  };
  const repository = { getBooks: vi.fn().mockResolvedValue(books) };
  const service = new DashboardIncomingService(
    repository as never,
    requests as never,
    { findAccessibleLibraryIds: vi.fn().mockResolvedValue([1]) } as never,
    new ReadingAttemptEventsService(),
    { versionsFor: vi.fn().mockResolvedValue(new Map([[7, 'v7']])) } as never,
  );
  return { service, requests };
}

describe('DashboardIncomingService', () => {
  it('lists what arrived, then what is moving, then what waits', async () => {
    const arrived = request(1, { status: 'available', matchedBookId: 7, download: { importedAt: daysAgo(1).toISOString(), progressPercent: 100 } });
    const moving = request(2, { status: 'downloading', download: { importedAt: null, progressPercent: 62 } });
    const { service } = makeService(
      { finished: [arrived], in_progress: [moving], needs_action: [request(3, { status: 'pending' }), request(4)] },
      new Map([[7, { book: { bookId: 7, title: 'Here' }, status: null, addedAt: daysAgo(1) }]]),
    );

    const { books, total } = await service.getOnItsWay(user());

    expect(total).toBe(4);
    expect(books.map((book) => [book.requestId, book.downloadProgress, book.book?.bookId ?? null])).toEqual([
      [1, null, 7],
      [2, 62, null],
      [3, null, null],
    ]);
    expect(books[0]!.book?.coverVersion).toBe('v7');
  });

  it('drops a book that arrived days ago, was opened, or can no longer be seen', async () => {
    const finished = [7, 8, 9].map((bookId) => request(bookId, { status: 'available', matchedBookId: bookId }));
    const { service } = makeService(
      { finished },
      new Map([
        [7, { book: { bookId: 7 }, status: null, addedAt: daysAgo(9) }],
        [8, { book: { bookId: 8 }, status: 'reading', addedAt: daysAgo(1) }],
      ]),
    );

    await expect(service.getOnItsWay(user())).resolves.toEqual({ books: [], total: 0 });
  });

  it('asks nothing for a reader who may not request books', async () => {
    const { service, requests } = makeService({});

    await expect(service.getOnItsWay(user([]))).resolves.toEqual({ books: [], total: 0 });
    expect(requests.listMine).not.toHaveBeenCalled();
  });
});
