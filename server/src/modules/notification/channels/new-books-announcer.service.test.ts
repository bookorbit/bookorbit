import { Logger } from '@nestjs/common';
import { ChannelOnlyEvent, type ChannelFactBook } from '@bookorbit/types';

import type { ChannelAnnouncement } from './channel-dispatcher.service';
import { ARRIVED_MS, LONGEST_MS, MAX_KNOWN_BOOKS, NewBooksAnnouncer, QUIET_MS } from './new-books-announcer.service';

const FICTION = 3;
const COMICS = 4;
const book = (id: number): ChannelFactBook => ({ id, title: `Book ${id}`, author: `Author ${id}` });
const range = (first: number, count: number) => Array.from({ length: count }, (_, index) => first + index);

/** Books are in "Fiction", other than those in `inComics` and those that are `gone`. */
function make({ gone = [] as number[], inComics = [] as number[] } = {}) {
  const libraryOf = (id: number) => (inComics.includes(id) ? { id: COMICS, name: 'Comics' } : { id: FICTION, name: 'Fiction' });
  const books = {
    findPresent: vi.fn((ids: number[]) =>
      Promise.resolve(
        ids
          .filter((id) => !gone.includes(id))
          .sort((a, b) => a - b)
          .map((id) => ({ id, library: libraryOf(id) })),
      ),
    ),
    findNames: vi.fn((ids: number[]) => Promise.resolve(new Map(ids.map((id) => [id, book(id)])))),
  };
  const dispatcher = {
    dispatch: vi.fn<(announcement: ChannelAnnouncement) => void>(),
    hearsOfNewBooks: vi.fn(() => Promise.resolve(true)),
  };
  const announcer = new NewBooksAnnouncer(books as never, dispatcher as never, () => new Date());
  const messages = () => dispatcher.dispatch.mock.calls.map(([sent]) => sent);
  const counts = () => messages().map(({ facts }) => facts?.count);
  return { announcer, books, dispatcher, messages, counts };
}

describe('NewBooksAnnouncer', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('says it once a minute has passed without another book, with the first five by name', async () => {
    const { announcer, books, messages } = make();
    announcer.record(FICTION, [12]);
    await vi.advanceTimersByTimeAsync(QUIET_MS - 1_000);
    announcer.record(FICTION, range(1, 7));
    await vi.advanceTimersByTimeAsync(QUIET_MS - 1);
    expect(messages()).toEqual([]);
    // Nothing is read before: an upload fills in its title after the book is there.
    expect(books.findNames).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(messages()).toEqual([
      {
        event: ChannelOnlyEvent.BooksAdded,
        facts: { library: { id: FICTION, name: 'Fiction' }, count: 8, books: range(1, 5).map(book) },
        scope: { kind: 'library', libraryId: FICTION },
        actionUrl: '/library/3',
        withoutRequested: new Map(),
      },
    ]);
  });

  it('goes on after ten minutes, however many still come', async () => {
    const { announcer, counts } = make();
    for (let second = 0; second < 1_190; second += 10) {
      announcer.record(FICTION, [second + 1]);
      await vi.advanceTimersByTimeAsync(10_000);
    }
    expect(counts()).toEqual([LONGEST_MS / 10_000]);
    await vi.advanceTimersByTimeAsync(QUIET_MS);
    expect(counts()).toEqual([60, 59]);
  });

  it('makes one message of a scan, however long it takes and however quiet it is in between', async () => {
    const { announcer, counts } = make();
    announcer.scanStarted(FICTION);
    for (const minute of range(0, 60)) {
      announcer.record(FICTION, range(minute * 100 + 1, 100));
      await vi.advanceTimersByTimeAsync(minute === 30 ? 20 * 60_000 : 60_000);
    }
    expect(counts()).toEqual([]);

    announcer.scanEnded(FICTION);
    await vi.advanceTimersByTimeAsync(5_000);
    announcer.scanStarted(FICTION);
    announcer.record(FICTION, [6_001]);
    await vi.advanceTimersByTimeAsync(QUIET_MS);
    announcer.scanEnded(FICTION);
    expect(counts()).toEqual([]);
    await vi.advanceTimersByTimeAsync(QUIET_MS);
    expect(counts()).toEqual([6_001]);
  });

  it('waits for the last of several scans that run at once', async () => {
    const { announcer, counts } = make();
    announcer.scanStarted(FICTION);
    announcer.scanStarted(FICTION);
    announcer.record(FICTION, [1]);
    announcer.scanEnded(FICTION);
    await vi.advanceTimersByTimeAsync(2 * QUIET_MS);
    expect(counts()).toEqual([]);
    announcer.scanEnded(FICTION);
    await vi.advanceTimersByTimeAsync(QUIET_MS);
    expect(counts()).toEqual([1]);
  });

  it('takes what came just before the scan into the same message', async () => {
    const { announcer, counts } = make();
    announcer.record(FICTION, [1]);
    await vi.advanceTimersByTimeAsync(30_000);
    announcer.scanStarted(FICTION);
    await vi.advanceTimersByTimeAsync(5 * QUIET_MS);
    announcer.record(FICTION, [2]);
    announcer.scanEnded(FICTION);
    await vi.advanceTimersByTimeAsync(QUIET_MS);
    expect(counts()).toEqual([2]);
  });

  it('makes one message of several scans that follow each other', async () => {
    const { announcer, counts } = make();
    for (const scan of range(0, 3)) {
      announcer.scanStarted(FICTION);
      announcer.record(FICTION, [scan + 1]);
      await vi.advanceTimersByTimeAsync(2 * QUIET_MS);
      announcer.scanEnded(FICTION);
      await vi.advanceTimersByTimeAsync(5_000);
    }
    expect(counts()).toEqual([]);
    await vi.advanceTimersByTimeAsync(QUIET_MS);
    expect(counts()).toEqual([3]);
  });

  it('waits for the scan that follows a long one, also when a book had come before both', async () => {
    const { announcer, counts } = make();
    announcer.record(FICTION, [1]);
    await vi.advanceTimersByTimeAsync(QUIET_MS / 2);
    announcer.scanStarted(FICTION);
    announcer.record(FICTION, [2]);
    await vi.advanceTimersByTimeAsync(60 * QUIET_MS);
    announcer.scanEnded(FICTION);
    await vi.advanceTimersByTimeAsync(5_000);
    announcer.scanStarted(FICTION);
    announcer.record(FICTION, [3]);
    announcer.scanEnded(FICTION);
    expect(counts()).toEqual([]);
    await vi.advanceTimersByTimeAsync(QUIET_MS);
    expect(counts()).toEqual([3]);
  });

  it('does not wait for ever for scans that never stop following each other', async () => {
    const { announcer, counts } = make();
    announcer.scanStarted(FICTION);
    announcer.record(FICTION, [1]);
    announcer.scanEnded(FICTION);
    for (let waited = 0; waited < LONGEST_MS; waited += QUIET_MS) {
      announcer.scanStarted(FICTION);
      await vi.advanceTimersByTimeAsync(QUIET_MS - 1_000);
      announcer.scanEnded(FICTION);
      await vi.advanceTimersByTimeAsync(1_000);
    }
    expect(counts()).toEqual([1]);
  });

  it('keeps the libraries apart, also while only one of them is scanned', async () => {
    const { announcer, messages } = make({ inComics: [2] });
    announcer.scanStarted(FICTION);
    announcer.record(FICTION, [1]);
    announcer.record(COMICS, [2]);
    await vi.advanceTimersByTimeAsync(QUIET_MS);
    expect(messages().map(({ facts }) => facts?.library?.name)).toEqual(['Comics']);
  });

  it('leaves out what is gone, and says nothing when nothing is left', async () => {
    const { announcer, counts, messages } = make({ gone: [2, 9] });
    announcer.record(FICTION, [1, 2, 3]);
    announcer.record(COMICS, [9]);
    await vi.advanceTimersByTimeAsync(QUIET_MS);
    expect(counts()).toEqual([2]);
    expect(messages()[0].facts?.books?.map(({ id }) => id)).toEqual([1, 3]);
  });

  it('announces a book that was moved on for the library it is in now, and to nobody for the one it came to', async () => {
    const { announcer, messages } = make({ inComics: [2, 4] });
    announcer.record(FICTION, [1, 2, 3, 4]);
    announcer.requestArrived(2, [70]);
    await vi.advanceTimersByTimeAsync(QUIET_MS);
    const fiction = { id: FICTION, name: 'Fiction' };
    const comics = { id: COMICS, name: 'Comics' };
    expect(messages()).toEqual([
      {
        event: ChannelOnlyEvent.BooksAdded,
        facts: { library: fiction, count: 2, books: [1, 3].map(book) },
        scope: { kind: 'library', libraryId: FICTION },
        actionUrl: '/library/3',
        withoutRequested: new Map(),
      },
      {
        event: ChannelOnlyEvent.BooksAdded,
        facts: { library: comics, count: 2, books: [2, 4].map(book) },
        scope: { kind: 'library', libraryId: COMICS },
        actionUrl: '/library/4',
        withoutRequested: new Map([null, 70].map((userId) => [userId, { library: comics, count: 1, books: [book(4)] }])),
      },
    ]);
  });

  it('counts a book once, and only counts what it cannot remember', async () => {
    const { announcer, books, counts } = make();
    announcer.record(FICTION, [1, 1]);
    announcer.record(FICTION, [1]);
    announcer.record(FICTION, range(2, MAX_KNOWN_BOOKS + 9));
    announcer.record(FICTION, [1]);
    await vi.advanceTimersByTimeAsync(QUIET_MS);
    expect(books.findPresent.mock.calls[0][0]).toHaveLength(MAX_KNOWN_BOOKS);
    expect(counts()).toEqual([MAX_KNOWN_BOOKS + 10]);
  });

  it('counts those it cannot remember for the library they came to, and not for one that others were moved to', async () => {
    const { announcer, counts } = make({ inComics: [1] });
    announcer.record(FICTION, range(1, MAX_KNOWN_BOOKS + 10));
    await vi.advanceTimersByTimeAsync(QUIET_MS);
    expect(counts()).toEqual([1, MAX_KNOWN_BOOKS + 9]);
  });

  it('does nothing at all when no book was new', async () => {
    const { announcer, books, dispatcher } = make();
    announcer.record(FICTION, []);
    announcer.scanStarted(FICTION);
    announcer.scanEnded(FICTION);
    announcer.scanEnded(COMICS);
    await vi.advanceTimersByTimeAsync(LONGEST_MS);
    expect(dispatcher.hearsOfNewBooks).not.toHaveBeenCalled();
    expect(books.findPresent).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('looks nothing up, and does not claim to have said anything, while no channel wants to hear of new books', async () => {
    const { announcer, books, dispatcher, messages } = make();
    dispatcher.hearsOfNewBooks.mockResolvedValueOnce(false);
    announcer.record(FICTION, [1]);
    await vi.advanceTimersByTimeAsync(LONGEST_MS);
    expect(messages()).toEqual([]);
    expect(books.findPresent).not.toHaveBeenCalled();
    expect(books.findNames).not.toHaveBeenCalled();
    expect(Logger.prototype.log).not.toHaveBeenCalled();

    announcer.record(FICTION, [2]);
    await vi.advanceTimersByTimeAsync(QUIET_MS);
    expect(messages()).toHaveLength(1);
  });

  it('does not keep the process alive for a message that waits', () => {
    const { announcer } = make();
    const timer = vi.spyOn(globalThis, 'setTimeout');
    announcer.record(FICTION, [1]);
    expect((timer.mock.results[0].value as NodeJS.Timeout).hasRef()).toBe(false);
  });

  describe('when the books cannot be read', () => {
    it('never throws into what added them, and tries once more after a minute, with what came meanwhile', async () => {
      const { announcer, books, counts } = make();
      books.findPresent.mockRejectedValueOnce(new Error('database away'));
      announcer.record(FICTION, range(1, MAX_KNOWN_BOOKS + 5));
      await vi.advanceTimersByTimeAsync(QUIET_MS);
      expect(counts()).toEqual([]);
      expect(Logger.prototype.warn).toHaveBeenCalledExactlyOnceWith(
        expect.stringMatching(/\[fail\] libraryId=3 count=20005 .*error="database away".* tried again/),
      );

      announcer.record(FICTION, [1, MAX_KNOWN_BOOKS + 6]);
      await vi.advanceTimersByTimeAsync(QUIET_MS - 1);
      expect(counts()).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(counts()).toEqual([MAX_KNOWN_BOOKS + 6]);
      expect(books.findPresent.mock.calls[1][0]).toHaveLength(MAX_KNOWN_BOOKS);
      expect(Logger.prototype.error).not.toHaveBeenCalled();
    });

    it('gives up after the second time, says what was lost, and goes on with what comes later', async () => {
      const { announcer, books, counts } = make();
      books.findPresent.mockRejectedValueOnce(new Error('database away')).mockRejectedValueOnce(new Error('still away'));
      announcer.record(FICTION, [1, 2]);
      await vi.advanceTimersByTimeAsync(2 * QUIET_MS);
      expect(Logger.prototype.error).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/\[fail\] libraryId=3 count=2 .*error="still away"/));
      await vi.advanceTimersByTimeAsync(LONGEST_MS);
      expect(books.findPresent).toHaveBeenCalledTimes(2);
      expect(vi.getTimerCount()).toBe(0);

      books.findPresent.mockRejectedValueOnce(new Error('away again'));
      announcer.record(FICTION, [3]);
      await vi.advanceTimersByTimeAsync(2 * QUIET_MS);
      expect(counts()).toEqual([1]);
    });

    it('waits for the end of a scan with the second time as well', async () => {
      const { announcer, books, counts } = make();
      books.findPresent.mockRejectedValueOnce(new Error('database away'));
      announcer.record(FICTION, [1]);
      await vi.advanceTimersByTimeAsync(QUIET_MS - 1);
      announcer.scanStarted(FICTION);
      await announcer.flush();
      await vi.advanceTimersByTimeAsync(5 * QUIET_MS);
      announcer.record(FICTION, [2]);
      announcer.scanEnded(FICTION);
      expect(counts()).toEqual([]);
      await vi.advanceTimersByTimeAsync(QUIET_MS);
      expect(counts()).toEqual([2]);
    });
  });

  it('says what it knows when the server stops, also in the middle of a scan', async () => {
    const { announcer, counts } = make({ inComics: [9] });
    announcer.record(COMICS, [9]);
    announcer.scanStarted(FICTION);
    announcer.record(FICTION, [1, 2]);
    await announcer.beforeApplicationShutdown();
    expect(counts().sort()).toEqual([1, 2]);
    expect(vi.getTimerCount()).toBe(0);
    expect(Logger.prototype.warn).not.toHaveBeenCalled();
  });

  it('holds up the stop of the server only for a while, says what was lost, and says no more when the answer comes after all', async () => {
    const { announcer, books, messages } = make();
    const gaveUp = new AbortController();
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(gaveUp.signal);
    const answers: (() => void)[] = [];
    books.findPresent.mockImplementation(
      (ids) => new Promise((resolve) => answers.push(() => resolve(ids.map((id) => ({ id, library: { id: FICTION, name: 'Fiction' } }))))),
    );
    announcer.record(COMICS, [9]);
    await vi.advanceTimersByTimeAsync(QUIET_MS);
    announcer.record(FICTION, [1, 2]);

    const stopped = vi.fn();
    const stop = announcer.beforeApplicationShutdown().then(stopped);
    await vi.advanceTimersByTimeAsync(1);
    expect(answers).toHaveLength(2);
    expect(stopped).not.toHaveBeenCalled();
    gaveUp.abort();
    await stop;
    expect(Logger.prototype.warn).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/\[fail\] lost=3 libraries=2 - /));

    answers.forEach((answer) => answer());
    await vi.advanceTimersByTimeAsync(LONGEST_MS);
    expect(messages()).toEqual([]);
    expect(Logger.prototype.log).not.toHaveBeenCalled();
  });

  it('does not try again once the server stops', async () => {
    const { announcer, books, counts } = make();
    books.findPresent.mockRejectedValueOnce(new Error('database away'));
    announcer.record(FICTION, [1]);
    await announcer.beforeApplicationShutdown();
    expect(Logger.prototype.error).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/\[fail\] libraryId=3 count=1 /));
    expect(vi.getTimerCount()).toBe(0);
    expect(counts()).toEqual([]);
  });

  describe('for readers who asked for one of the books', () => {
    const leftFor = ({ messages }: ReturnType<typeof make>) => messages()[0].withoutRequested;

    it('leaves their own out, or all of them for shared channels, and names the next ones instead', async () => {
      const made = make();
      made.announcer.record(FICTION, range(1, 7));
      made.announcer.requestArrived(2, [70, 71]);
      made.announcer.requestArrived(4, [70]);
      made.announcer.requestArrived(6, [72]);
      await vi.advanceTimersByTimeAsync(QUIET_MS);

      expect(made.counts()).toEqual([7]);
      const library = { id: FICTION, name: 'Fiction' };
      expect(leftFor(made)).toEqual(
        new Map([
          [70, { library, count: 5, books: [1, 3, 5, 6, 7].map(book) }],
          [71, { library, count: 6, books: [1, 3, 4, 5, 6].map(book) }],
          [72, { library, count: 6, books: [1, 2, 3, 4, 5].map(book) }],
          [null, { library, count: 4, books: [1, 3, 5, 7].map(book) }],
        ]),
      );
    });

    it('has nothing for somebody who asked for all of them', async () => {
      const made = make();
      made.announcer.record(FICTION, [1]);
      made.announcer.requestArrived(1, [70]);
      made.announcer.requestArrived(1, [71]);
      await vi.advanceTimersByTimeAsync(QUIET_MS);
      expect(leftFor(made)).toEqual(
        new Map([
          [null, null],
          [70, null],
          [71, null],
        ]),
      );
    });

    it('remembers who was told for as long as the book waits, and through a second try', async () => {
      const made = make();
      made.announcer.scanStarted(FICTION);
      made.announcer.record(FICTION, [1, 2]);
      made.announcer.requestArrived(1, [70]);
      await vi.advanceTimersByTimeAsync(2 * ARRIVED_MS);
      made.announcer.requestArrived(8, [71]);
      made.books.findPresent.mockRejectedValueOnce(new Error('database away'));
      made.announcer.scanEnded(FICTION);
      await vi.advanceTimersByTimeAsync(2 * QUIET_MS);
      const left = { library: { id: FICTION, name: 'Fiction' }, count: 1, books: [book(2)] };
      expect(leftFor(made)).toEqual(new Map([null, 70].map((userId) => [userId, left])));
    });

    it('counts the quarter of an hour from the last time somebody was told', async () => {
      const made = make();
      made.announcer.requestArrived(1, [70]);
      made.announcer.requestArrived(2, [71]);
      await vi.advanceTimersByTimeAsync(ARRIVED_MS - QUIET_MS);
      made.announcer.requestArrived(1, [72]);
      await vi.advanceTimersByTimeAsync(ARRIVED_MS - 2 * QUIET_MS);
      made.announcer.requestArrived(8, [73]);
      made.announcer.record(FICTION, [1, 2]);
      await vi.advanceTimersByTimeAsync(QUIET_MS);
      expect([...leftFor(made)!.keys()]).toEqual([null, 70, 72]);
    });

    it('forgets after a quarter of an hour who was told', async () => {
      const made = make();
      made.announcer.requestArrived(1, [70]);
      await vi.advanceTimersByTimeAsync(ARRIVED_MS);
      made.announcer.requestArrived(8, [71]);
      made.announcer.record(FICTION, [1]);
      await vi.advanceTimersByTimeAsync(QUIET_MS);
      expect(leftFor(made)).toEqual(new Map());
    });
  });
});
