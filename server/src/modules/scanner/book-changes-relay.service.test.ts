import { Logger } from '@nestjs/common';

import { BookChangesService } from '../../common/book-changes/book-changes.service';
import { BOOK_CHANGES_PUSH_MS, BookChangesRelay } from './book-changes-relay.service';

function setup() {
  const changes = new BookChangesService();
  const scannerRepo = { findLibraryIdsOfBooks: vi.fn((bookIds: number[]) => Promise.resolve(bookIds.length > 0 ? [7] : [])) };
  const gateway = { hasClients: vi.fn().mockReturnValue(true), emitBooksChanged: vi.fn() };
  const relay = new BookChangesRelay(changes, scannerRepo as never, gateway as never);
  relay.onModuleInit();
  return { relay, changes, scannerRepo, gateway };
}

describe('BookChangesRelay', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('pushes the first change at once, to the libraries of the changed books', async () => {
    const { changes, scannerRepo, gateway } = setup();

    changes.notify({ bookIds: [1, 2] });
    await vi.advanceTimersByTimeAsync(0);

    expect(scannerRepo.findLibraryIdsOfBooks).toHaveBeenCalledExactlyOnceWith([1, 2]);
    expect(gateway.emitBooksChanged).toHaveBeenCalledExactlyOnceWith({ libraryIds: [7], userIds: [] });
  });

  it('gathers what follows into one push per window, and never drops the last change', async () => {
    const { changes, scannerRepo, gateway } = setup();
    changes.notify({ bookIds: [1] });
    await vi.advanceTimersByTimeAsync(0);

    for (let bookId = 2; bookId <= 500; bookId++) changes.notify({ bookIds: [bookId] });
    changes.notify({ bookIds: [500] });
    await vi.advanceTimersByTimeAsync(BOOK_CHANGES_PUSH_MS - 1);
    expect(gateway.emitBooksChanged).toHaveBeenCalledOnce();

    await vi.advanceTimersByTimeAsync(1);
    expect(gateway.emitBooksChanged).toHaveBeenCalledTimes(2);
    expect(scannerRepo.findLibraryIdsOfBooks.mock.calls[1]![0]).toHaveLength(499);

    await vi.advanceTimersByTimeAsync(BOOK_CHANGES_PUSH_MS * 5);
    expect(gateway.emitBooksChanged).toHaveBeenCalledTimes(2);
  });

  it('tells each library books moved between once, with the libraries of other changed books', async () => {
    const { changes, gateway } = setup();

    changes.notify({ libraryIds: [3, 7] });
    changes.notify({ bookIds: [1] });
    await vi.advanceTimersByTimeAsync(0);

    expect(gateway.emitBooksChanged).toHaveBeenCalledExactlyOnceWith({ libraryIds: [3, 7], userIds: [] });
  });

  it('keeps one reader’s own changes to that reader', async () => {
    const { changes, gateway } = setup();

    changes.notify({ userId: 3 });
    changes.notify({ userId: 9 });
    changes.notify({ userId: 3 });
    await vi.advanceTimersByTimeAsync(0);

    expect(gateway.emitBooksChanged).toHaveBeenCalledExactlyOnceWith({ libraryIds: [], userIds: [3, 9] });
  });

  it('tells everyone about a change to every reader, without looking libraries up', async () => {
    const { changes, scannerRepo, gateway } = setup();

    changes.notify({ bookIds: [1] });
    changes.notify({ everyone: true });
    await vi.advanceTimersByTimeAsync(0);

    expect(scannerRepo.findLibraryIdsOfBooks).not.toHaveBeenCalled();
    expect(gateway.emitBooksChanged).toHaveBeenCalledExactlyOnceWith('everyone');
  });

  it('tells everyone when the libraries cannot be looked up', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { changes, scannerRepo, gateway } = setup();
    scannerRepo.findLibraryIdsOfBooks.mockRejectedValueOnce(new Error('db down'));

    changes.notify({ bookIds: [1] });
    await vi.advanceTimersByTimeAsync(0);

    expect(gateway.emitBooksChanged).toHaveBeenCalledExactlyOnceWith('everyone');
    expect(warn).toHaveBeenCalledOnce();
  });

  it('pushes nothing for books that are gone', async () => {
    const { changes, scannerRepo, gateway } = setup();
    scannerRepo.findLibraryIdsOfBooks.mockResolvedValueOnce([]);

    changes.notify({ bookIds: [99] });
    await vi.advanceTimersByTimeAsync(0);

    expect(gateway.emitBooksChanged).not.toHaveBeenCalled();
  });

  it('does no work while no client is connected', async () => {
    const { changes, scannerRepo, gateway } = setup();
    gateway.hasClients.mockReturnValue(false);

    changes.notify({ bookIds: [1] });
    await vi.advanceTimersByTimeAsync(BOOK_CHANGES_PUSH_MS);

    expect(scannerRepo.findLibraryIdsOfBooks).not.toHaveBeenCalled();
    expect(gateway.emitBooksChanged).not.toHaveBeenCalled();
  });

  it('stops hearing and drops a waiting push on shutdown', async () => {
    const { relay, changes, gateway } = setup();
    changes.notify({ bookIds: [1] });

    relay.onModuleDestroy();
    changes.notify({ bookIds: [2] });
    await vi.advanceTimersByTimeAsync(BOOK_CHANGES_PUSH_MS);

    expect(gateway.emitBooksChanged).not.toHaveBeenCalled();
  });
});
