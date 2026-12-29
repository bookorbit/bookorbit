import { DrizzleQueryError } from 'drizzle-orm';
import { Logger } from '@nestjs/common';
import { ChannelOnlyEvent, NotificationLevel, NotificationType, Permission, channelPresetEvents, type ChannelEvents } from '@bookorbit/types';

import { ChannelDispatcher, MAX_PENDING_EVENTS, type ChannelAnnouncement } from './channel-dispatcher.service';
import type { ChannelReader } from './channel-reader.repository';
import { ChannelReaders } from './channel-readers.service';
import { ChannelSignals } from './channel-signals.service';

const EVERYTHING: ChannelEvents = {
  preset: 'custom',
  requestEvents: [NotificationType.BookRequestSubmitted, NotificationType.BookRequestAvailable],
  levels: { scanning: NotificationLevel.All },
  newBooks: 'all',
};
const NOTHING: ChannelEvents = { preset: 'custom', requestEvents: [], levels: {}, newBooks: 'off' };

const QUEUED = { added: 1, joined: 0, skipped: 0, stuck: [], overflow: new Map() };

const listening = (id: number, overrides: Record<string, unknown> = {}) => ({
  id,
  userId: null,
  service: 'ntfy',
  events: EVERYTHING,
  hideDetails: false,
  ...overrides,
});

const reader = (id: number, overrides: Partial<ChannelReader> = {}): ChannelReader => ({
  id,
  isSuperuser: false,
  permissions: [Permission.NotificationAccess, Permission.BookRequestAccess],
  showBookRequests: true,
  locale: 'en',
  restricted: false,
  hiddenLibraryIds: [],
  ...overrides,
});

function make(channels: unknown[] = [listening(1)], accounts: ChannelReader[] = []) {
  let now = Date.parse('2026-12-27T12:00:00Z');
  const repository = { findListening: vi.fn().mockResolvedValue(channels) };
  const deliveries = { enqueue: vi.fn().mockResolvedValue(QUEUED) };
  const registry = {
    find: vi.fn((service: string) => ({ ntfy: { groups: true }, webhook: { groups: false } })[service]),
  };
  const accountsRepository = {
    findActive: vi.fn((ids: number[]) => Promise.resolve(accounts.filter(({ id }) => ids.includes(id)))),
    findOpenBooks: vi.fn(),
  };
  const signals = new ChannelSignals();
  const queued = vi.spyOn(signals, 'queued');
  const dispatcher = new ChannelDispatcher(
    repository as never,
    deliveries as never,
    registry as never,
    new ChannelReaders(accountsRepository as never),
    signals,
    () => new Date(now),
  );
  const send = async (announcement: ChannelAnnouncement) => {
    dispatcher.dispatch(announcement);
    await dispatcher.idle();
  };
  return { dispatcher, send, repository, deliveries, accountsRepository, signals, queued, advance: (ms: number) => (now += ms) };
}

const scan: ChannelAnnouncement = {
  event: NotificationType.ScanFailed,
  facts: { library: { id: 3, name: 'Fiction' } },
  scope: { kind: 'library', libraryId: 3 },
};
const request = {
  event: NotificationType.BookRequestSubmitted,
  scope: { kind: 'permission', permission: Permission.ManageBookRequests },
  facts: { request: { id: 7, status: 'pending', formats: ['ebook'] }, book: { title: 'Dune' }, requestedBy: 'Reader', cover: { bookId: 5 } },
  actionUrl: '/requests/7?tab=all',
} satisfies ChannelAnnouncement;

describe('ChannelDispatcher', () => {
  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it('queues an event for the channels that want it, and wakes the worker', async () => {
    const { send, deliveries, queued } = make([listening(1), listening(2, { events: NOTHING }), listening(3, { service: 'webhook' })]);
    await send(request);

    expect(deliveries.enqueue).toHaveBeenCalledTimes(1);
    const [{ event, targets }] = deliveries.enqueue.mock.calls[0];
    expect(event).toBe(NotificationType.BookRequestSubmitted);
    expect(targets.map((t: { channelId: number; groupKey: string | null }) => [t.channelId, t.groupKey])).toEqual([
      [1, 'book_request_submitted'],
      [3, null],
    ]);
    expect(targets[0].facts).toMatchObject({ book: { title: 'Dune' }, path: '/requests/7?tab=all' });
    expect(queued).toHaveBeenCalledTimes(1);
  });

  it('stores nothing of the book or the person for a channel that hides them', async () => {
    const { send, deliveries } = make([listening(1, { hideDetails: true })]);
    await send(request);

    const [{ targets }] = deliveries.enqueue.mock.calls[0];
    expect(targets[0].facts).toEqual({ request: request.facts.request, path: '/requests/7?tab=all' });
  });

  it('stores only what an event is documented to have', async () => {
    const { send, deliveries } = make();
    await send({
      ...scan,
      facts: { ...scan.facts, note: 'ENOENT: /srv/books', reason: '/srv/books' },
      actionUrl: 'https://evil.example.com',
    });

    expect(deliveries.enqueue.mock.calls[0][0].targets[0].facts).toEqual({ library: { id: 3, name: 'Fiction' }, path: '/library/3' });
  });

  it('asks the database nothing for each event while there is no channel', async () => {
    const { send, repository, deliveries, advance } = make([]);
    for (let i = 0; i < 20; i += 1) await send(scan);
    expect(repository.findListening).toHaveBeenCalledTimes(1);
    expect(deliveries.enqueue).not.toHaveBeenCalled();

    advance(30_000);
    await send(scan);
    expect(repository.findListening).toHaveBeenCalledTimes(2);
  });

  it('looks again as soon as a channel was changed', async () => {
    const { send, repository, signals } = make([]);
    await send(scan);
    signals.changed();
    await send(scan);
    expect(repository.findListening).toHaveBeenCalledTimes(2);
  });

  it('does not keep channels that were read while one was being changed', async () => {
    const { send, repository, signals } = make([]);
    let answer: (channels: unknown[]) => void = () => undefined;
    repository.findListening.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const first = send(scan);
    signals.changed();
    answer([]);
    await first;
    await send(scan);
    expect(repository.findListening).toHaveBeenCalledTimes(2);
  });

  it('keeps what never leaves the bell out, before looking at anything', async () => {
    const { send, repository } = make([listening(1, { events: channelPresetEvents('everything', 'shared') })]);
    await send({ event: NotificationType.NotificationChannelPaused, scope: { kind: 'all' } });
    await send({ event: 'made_up' as never, scope: { kind: 'all' } });
    expect(repository.findListening).not.toHaveBeenCalled();
  });

  it('keeps what a reader achieved out of a shared channel, also one that takes everything', async () => {
    const { send, deliveries } = make([listening(1, { events: channelPresetEvents('everything', 'shared') })]);
    await send({ event: NotificationType.AchievementUnlocked, facts: { key: 'books_finished_1' }, scope: { kind: 'user', userId: 7 } });
    expect(deliveries.enqueue).not.toHaveBeenCalled();
  });

  describe('personal channels', () => {
    const available = {
      event: NotificationType.BookRequestAvailable,
      facts: { request: { id: 7, status: 'available', formats: ['ebook'] }, book: { title: 'Dune' }, requestedBy: 'Maya', cover: { bookId: 5 } },
      scope: { kind: 'users', userIds: [7, 8] },
      actionUrl: '/requests',
      actionUrlFor: new Map([[7, '/book/5']]),
      sharedActionUrl: '/requests/7?tab=all',
    } satisfies ChannelAnnouncement;
    const own = (id: number, userId: number, overrides: Record<string, unknown> = {}) => listening(id, { userId, ...overrides });
    const targetsOf = ({ deliveries }: ReturnType<typeof make>) =>
      (deliveries.enqueue.mock.calls[0]?.[0].targets ?? []) as {
        channelId: number;
        facts: Record<string, unknown>;
        groupKey: string | null;
        audience: unknown;
      }[];

    it('hear what their reader is meant by, each with the link that works for them, beside the shared ones', async () => {
      const made = make([listening(1), own(2, 7), own(3, 8), own(4, 9)], [reader(7), reader(8), reader(9)]);
      await made.send(available);

      expect(made.deliveries.enqueue).toHaveBeenCalledTimes(1);
      expect(targetsOf(made).map(({ channelId, facts }) => [channelId, facts.path])).toEqual([
        [1, '/requests/7?tab=all'],
        [2, '/book/5'],
        [3, '/requests'],
      ]);
    });

    it('do not alert readers to what they did themselves, and still alert everybody else', async () => {
      const made = make([listening(1), own(2, 7), own(3, 8)], [reader(7), reader(8)]);
      await made.send({ ...available, causedByUserId: 7 });
      expect(targetsOf(made).map(({ channelId }) => channelId)).toEqual([1, 3]);
    });

    it('say who asked only to those who manage requests', async () => {
      const manager = reader(8, { permissions: [...reader(8).permissions, Permission.ManageBookRequests] });
      const made = make([own(2, 7), own(3, 8)], [reader(7), manager]);
      await made.send(available);
      expect(targetsOf(made).map(({ facts }) => facts.requestedBy)).toEqual([undefined, 'Maya']);
    });

    it('hide the details when their reader wants that', async () => {
      const made = make([own(2, 7, { hideDetails: true })], [reader(7)]);
      await made.send(available);
      expect(targetsOf(made)[0].facts).toEqual({ request: available.facts.request, path: '/book/5' });
    });

    it('keep what was meant for a permission or a library with the message, and apart from what is the reader’s own', async () => {
      const manager = reader(7, { permissions: [...reader(7).permissions, Permission.ManageBookRequests, Permission.ManageLibraries] });
      const made = make([own(2, 7)], [manager]);
      await made.send(request);
      await made.send(scan);
      await made.send(available);
      const targets = made.deliveries.enqueue.mock.calls.map(
        ([
          {
            targets: [target],
          },
        ]) => [target.groupKey, target.audience],
      );
      expect(targets).toEqual([
        ['book_request_submitted:manage_book_requests', { permission: 'manage_book_requests' }],
        ['scan_failed:3:library-3', { libraryId: 3 }],
        ['book_request_available', null],
      ]);
      expect(made.accountsRepository.findActive.mock.calls).toEqual([
        [[7], undefined],
        [[7], 3],
        [[7], undefined],
      ]);
    });

    it('cost one look at the readers, however many there are, and none when no channel wants the event', async () => {
      const readers = Array.from({ length: 200 }, (_, index) => reader(index + 1));
      const made = make(
        readers.flatMap(({ id }) => [own(id * 2, id), own(id * 2 + 1, id)]),
        readers,
      );
      await made.send({ ...available, scope: { kind: 'all' }, actionUrlFor: undefined });
      expect(targetsOf(made)).toHaveLength(400);
      expect(made.accountsRepository.findActive).toHaveBeenCalledTimes(1);
      expect(made.accountsRepository.findActive.mock.calls[0][0]).toHaveLength(200);
      expect(made.deliveries.enqueue).toHaveBeenCalledTimes(1);

      const quiet = make([listening(1), own(2, 7, { events: NOTHING }), own(3, 9)], [reader(7), reader(9)]);
      await quiet.send(available);
      expect(quiet.accountsRepository.findActive).not.toHaveBeenCalled();
      expect(targetsOf(quiet).map(({ channelId }) => channelId)).toEqual([1]);
    });
  });

  describe('about new books', () => {
    const library = { id: 3, name: 'Fiction' };
    const books = [1, 2].map((id) => ({ id, title: `Book ${id}` }));
    const added: ChannelAnnouncement = {
      event: ChannelOnlyEvent.BooksAdded,
      facts: { library, count: 2, books },
      scope: { kind: 'library', libraryId: 3 },
      actionUrl: '/library/3',
    };
    const factsOf = ({ deliveries }: ReturnType<typeof make>) =>
      Object.fromEntries(
        ((deliveries.enqueue.mock.calls[0]?.[0].targets ?? []) as { channelId: number; facts: Record<string, unknown> }[]).map(
          ({ channelId, facts }) => [channelId, facts],
        ),
      );
    const path = '/library/3';

    it('tells a restricted reader the library alone, and one who hides it nothing', async () => {
      const made = make(
        [listening(1), ...[7, 8, 9].map((userId) => listening(userId, { userId }))],
        [reader(7), reader(8, { restricted: true }), reader(9, { hiddenLibraryIds: [3] })],
      );
      await made.send(added);
      expect(factsOf(made)).toEqual({ 1: { library, count: 2, books, path }, 7: { library, count: 2, books, path }, 8: { library, path } });
    });

    it('leaves a reader’s own request out of the channel that already said it is there', async () => {
      const quiet = { ...EVERYTHING, requestEvents: [] };
      const made = make(
        [
          listening(1),
          listening(70, { userId: 7 }),
          listening(71, { userId: 7, events: quiet }),
          listening(80, { userId: 8 }),
          listening(90, { userId: 9 }),
        ],
        [reader(7), reader(8), reader(9)],
      );
      const left = { library, count: 1, books: [books[1]] };
      await made.send({
        ...added,
        withoutRequested: new Map([
          [7, null],
          [8, left],
        ]),
      });
      const everything = { library, count: 2, books, path };
      expect(factsOf(made)).toEqual({ 1: everything, 71: everything, 80: { ...left, path }, 90: everything });
    });

    it('leaves nothing out for a reader who is not told of requests any more, whatever their channel is set to', async () => {
      const made = make(
        [listening(70, { userId: 7 }), listening(80, { userId: 8 }), listening(90, { userId: 9 })],
        [reader(7, { showBookRequests: false }), reader(8, { permissions: [Permission.NotificationAccess] }), reader(9)],
      );
      const requested = new Map([7, 8, 9].map((id) => [id, null]));
      await made.send({ ...added, withoutRequested: requested });
      expect(Object.keys(factsOf(made))).toEqual(['70', '80']);
    });

    it('leaves every requested book out of a shared channel that said it is there, and sends nothing when that is all', async () => {
      const quiet = { ...EVERYTHING, requestEvents: [NotificationType.BookRequestSubmitted] };
      const made = make([
        listening(1),
        listening(2, { events: quiet }),
        listening(3, { events: channelPresetEvents('requests_and_problems', 'shared') }),
      ]);
      const left = { library, count: 1, books: [books[1]] };
      await made.send({ ...added, withoutRequested: new Map([[null, left]]) });
      expect(factsOf(made)).toEqual({ 1: { ...left, path }, 2: { library, count: 2, books, path }, 3: { ...left, path } });

      made.deliveries.enqueue.mockClear();
      await made.send({ ...added, withoutRequested: new Map([[null, null]]) });
      expect(Object.keys(factsOf(made))).toEqual(['2']);
    });

    it.each([
      [[NOTHING], false],
      [[], false],
      [[NOTHING, { ...NOTHING, newBooks: [99] }], true],
      [[channelPresetEvents('problems', 'shared')], false],
      [[channelPresetEvents('everything', 'shared')], true],
    ] as [ChannelEvents[], boolean][])('says whether any channel hears of them: %j', async (channels, expected) => {
      const { dispatcher, repository } = make(channels.map((events, index) => listening(index + 1, { events })));
      await expect(dispatcher.hearsOfNewBooks()).resolves.toBe(expected);
      await dispatcher.hearsOfNewBooks();
      expect(repository.findListening).toHaveBeenCalledTimes(1);
    });
  });

  it('never throws, reads again after a failed look, and says what it had to drop', async () => {
    const { send, repository, deliveries } = make();
    repository.findListening.mockRejectedValueOnce(new Error('database away'));
    await send(scan);
    expect(Logger.prototype.error).toHaveBeenCalledWith(expect.stringContaining('errorClass=Error error="database away"'));

    deliveries.enqueue.mockResolvedValueOnce({ ...QUEUED, stuck: [2], overflow: new Map([[1, 4]]) });
    await send(scan);
    expect(deliveries.enqueue).toHaveBeenCalledTimes(1);
    expect(Logger.prototype.warn).toHaveBeenCalledWith(expect.stringContaining('channelId=1 dropped=4'));
    expect(Logger.prototype.warn).toHaveBeenCalledWith(expect.stringContaining('channelId=2 type=scan_failed'));
  });

  it('does not write what an event was about into the log when a query fails', async () => {
    const { send, deliveries } = make();
    deliveries.enqueue.mockRejectedValueOnce(
      new DrizzleQueryError('insert into x values ($1)', ['Dune'], new Error('invalid input syntax for type json')),
    );
    await send(request);
    const [line] = vi.mocked(Logger.prototype.error).mock.calls[0];
    expect(line).toContain('invalid input syntax for type json');
    expect(line).not.toContain('Dune');
  });

  it('lets the caller go on at once, and passes events one at a time in their order', async () => {
    const { dispatcher, deliveries, advance } = make();
    const answers: (() => void)[] = [];
    deliveries.enqueue.mockImplementation(() => new Promise((resolve) => answers.push(() => resolve(QUEUED))));
    const facts = { library: { id: 1, name: 'Fiction' } };
    for (let id = 1; id <= 3; id += 1) {
      facts.library.id = id;
      dispatcher.dispatch({ ...scan, facts });
      advance(1_000);
    }
    facts.library.name = 'Changed by the caller afterwards';

    for (let open = 1; open <= 3; open += 1) {
      await vi.waitFor(() => expect(answers).toHaveLength(open));
      answers[open - 1]();
    }
    await dispatcher.idle();
    expect(deliveries.enqueue.mock.calls.map(([{ targets }, at]) => [targets[0].facts.library, (at as Date).toISOString()])).toEqual([
      [{ id: 1, name: 'Fiction' }, '2026-12-27T12:00:00.000Z'],
      [{ id: 2, name: 'Fiction' }, '2026-12-27T12:00:01.000Z'],
      [{ id: 3, name: 'Fiction' }, '2026-12-27T12:00:02.000Z'],
    ]);
  });

  it('is bounded, and says once that it is full and how much was left out', async () => {
    const { dispatcher, deliveries } = make();
    let go: () => void = () => undefined;
    deliveries.enqueue.mockReturnValueOnce(new Promise((resolve) => (go = () => resolve(QUEUED))));
    // One is on its way, and the rest fill the lane.
    for (let index = 0; index < MAX_PENDING_EVENTS + 4; index += 1) dispatcher.dispatch(scan);
    const warnings = () => vi.mocked(Logger.prototype.warn).mock.calls.map(([line]) => line as string);
    expect(warnings()).toEqual([expect.stringContaining(`pending=${MAX_PENDING_EVENTS}`)]);

    go();
    await dispatcher.idle();
    expect(deliveries.enqueue).toHaveBeenCalledTimes(MAX_PENDING_EVENTS + 1);
    expect(warnings().slice(1)).toEqual([expect.stringContaining('lost=3')]);
  });

  describe('at shutdown', () => {
    it('queues what is still in the lane before it lets the server go', async () => {
      const { dispatcher, deliveries } = make();
      deliveries.enqueue.mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve(QUEUED), 5)));
      for (let index = 0; index < 10; index += 1) dispatcher.dispatch(scan);
      await dispatcher.onApplicationShutdown();
      expect(deliveries.enqueue).toHaveBeenCalledTimes(10);
      expect(Logger.prototype.warn).not.toHaveBeenCalled();
    });

    it('waits for a database that does not answer only for a while, and says what was lost', async () => {
      const { dispatcher, deliveries } = make();
      vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort());
      deliveries.enqueue.mockReturnValue(new Promise(() => undefined));
      for (let index = 0; index < 3; index += 1) dispatcher.dispatch(scan);
      await dispatcher.onApplicationShutdown();
      expect(Logger.prototype.warn).toHaveBeenCalledWith(expect.stringContaining('lost=3'));
    });
  });

  it.each([
    [NotificationType.ScanFailed, { library: { id: 3, name: 'Fiction' } }, 3 * 3_600_000, 'scan_failed:3'],
    [NotificationType.BookRequestSubmitted, { request: { id: 7, status: 'pending', formats: [] } }, 600_000, 'book_request_submitted'],
    [ChannelOnlyEvent.BooksAdded, { library: { id: 3, name: 'Fiction' }, count: 1 }, 600_000, 'books_added:3'],
  ] as const)('groups %s as the table says', async (event, facts, windowMs, groupKey) => {
    const { send, deliveries } = make([listening(1, { events: { ...EVERYTHING, requestEvents: [event] } })]);
    await send({ event, facts: facts as never, scope: { kind: 'all' } });
    expect(deliveries.enqueue.mock.calls[0][0]).toMatchObject({ windowMs, targets: [{ groupKey }] });
  });
});
