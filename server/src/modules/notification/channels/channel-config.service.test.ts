import { ConflictException } from '@nestjs/common';
import { ChannelOnlyEvent, channelPresetEvents, type ChannelEvents, type ChannelFacts } from '@bookorbit/types';

import type { RequestUser } from '../../../common/types/request-user';
import type { NotificationChannelRow, NotificationDeliveryRow } from '../../../db/schema';
import { ChannelConfigService } from './channel-config.service';
import { ChannelSetup } from './channel-setup.service';

const MINE = 1;
const ALSO_MINE = 2;
const HIDDEN = 9;
const DELETED = 77;
const NOW = new Date('2026-12-28T12:00:00.000Z');
const ADMIN = { id: 1, username: 'sam', isSuperuser: true } as RequestUser;
const MANAGER = { id: 2, username: 'maya', isSuperuser: false } as RequestUser;

const byHand = (newBooks: ChannelEvents['newBooks'], levels: ChannelEvents['levels'] = {}): ChannelEvents => ({
  preset: 'custom',
  requestEvents: [],
  levels,
  newBooks,
});
const channelRow = (events: ChannelEvents, more: Partial<NotificationChannelRow> = {}) =>
  ({
    id: 5,
    userId: null,
    service: 'webhook',
    name: 'House',
    config: { topic: 'books' },
    secretsEnc: 'sealed',
    bodyTemplate: null,
    events,
    status: 'active',
    openToReaders: false,
    readerConfig: {},
    createdAt: NOW,
    updatedAt: NOW,
    ...more,
  }) as unknown as NotificationChannelRow;

const newBooks = (libraryId: number, more: Partial<NotificationDeliveryRow> = {}) =>
  ({
    id: 'a0000000-0000-4000-8000-000000000001',
    channelId: 5,
    event: ChannelOnlyEvent.BooksAdded,
    facts: [
      { library: { id: libraryId, name: 'Attic' }, count: 1, books: [{ id: 3, title: 'The Moonstone', author: 'Wilkie Collins' }], path: '/book/3' },
    ],
    count: 1,
    status: 'failed',
    tries: 1,
    recipient: null,
    createdAt: NOW,
    dueAt: NOW,
    finishedAt: NOW,
    ...more,
  }) as unknown as NotificationDeliveryRow;

/** Settings of a made-up service: `url` is secret, `topic` is not. */
interface Place {
  url?: string;
  topic?: string;
}

function setUp({ visible = [MINE, ALSO_MINE], row }: { visible?: number[]; row?: NotificationChannelRow } = {}) {
  const saved = { config: { topic: 'books' }, secrets: { url: 'https://old.example' } };
  const adapter = {
    configure: vi.fn(({ webhook }: { webhook?: Place }) => {
      const url = webhook?.url ?? saved.secrets.url;
      const topic = webhook?.topic ?? saved.config.topic;
      return { config: { topic }, secrets: { url }, changed: url !== saved.secrets.url || topic !== saved.config.topic };
    }),
    withoutLearned: ({ topic }: Place) => ({ topic }),
    view: () => ({}),
    host: () => 'old.example',
  };
  const channels = {
    create: vi.fn((_owner: null, values: object) => Promise.resolve({ ...channelRow(byHand('off')), ...values })),
    updateShared: vi.fn((_id: number, patch: object) => Promise.resolve({ row: { ...row, ...patch }, paused: [] })),
    findOne: vi.fn(() => Promise.resolve(row)),
    findAll: vi.fn(() => Promise.resolve(row ? [row] : [])),
  };
  const deliveries = {
    findLatest: vi.fn(() => Promise.resolve(new Map<number, NotificationDeliveryRow>())),
    countOpen: vi.fn(() => Promise.resolve(new Map())),
    findFailures: vi.fn(() => Promise.resolve(new Map())),
    findPage: vi.fn((): Promise<unknown> => Promise.resolve({ rows: [], hasMore: false, counts: { all: 0, problems: 0, waiting: 0 } })),
    findById: vi.fn((): Promise<NotificationDeliveryRow | undefined> => Promise.resolve(undefined)),
    resend: vi.fn((): Promise<NotificationDeliveryRow | null> => Promise.resolve(null)),
  };
  const libraryScope = { visibleIdsOrAll: vi.fn((user: RequestUser) => Promise.resolve(user.isSuperuser ? null : visible)) };
  const existing = { findExistingLibraryIds: vi.fn((ids: number[]) => Promise.resolve(new Set(ids.filter((id) => id !== DELETED)))) };
  const registry = { find: () => adapter, services: () => ['webhook'] };
  const destinations = { saved: vi.fn(() => Promise.resolve(saved)), seal: vi.fn(() => Promise.resolve('sealed again')) };
  const now = () => NOW;
  const setup = new ChannelSetup(deliveries as never, registry as never, destinations as never, {} as never, {} as never, existing as never, now);
  const service = new ChannelConfigService(
    channels as never,
    deliveries as never,
    registry as never,
    destinations as never,
    setup,
    { linkBase: null } as never,
    { changed: vi.fn(), queued: vi.fn() } as never,
    { announceAll: vi.fn() } as never,
    { emit: vi.fn() } as never,
    libraryScope as never,
    existing as never,
    now,
  );
  return { service, channels, deliveries, libraryScope, adapter };
}

const newChannel = (events: ChannelEvents) => ({ service: 'webhook', name: 'House', events, webhook: { url: 'https://new.example' } }) as never;
const codeOf = (work: Promise<unknown>) =>
  work.then(
    () => 'accepted',
    (error: ConflictException) => (error.getResponse() as { errorCode: string }).errorCode,
  );

describe('ChannelConfigService saving a channel again', () => {
  it('forgets what was learned about its service, also without a destination, and touches nothing else', async () => {
    const { service, channels, adapter } = setUp({ row: channelRow(byHand('off'), { config: { topic: 'books', pictures: false } }) });

    await service.updateShared(5, {}, ADMIN);
    await service.updateShared(5, { status: 'active' }, ADMIN);

    // No secret, no status and no other setting is written, and the service and its address are not looked at.
    expect(channels.updateShared.mock.calls.map(([, patch]) => patch)).toEqual([{ config: { topic: 'books' } }, { config: { topic: 'books' } }]);
    expect(adapter.configure).not.toHaveBeenCalled();
  });

  it('writes no settings when nothing was learned', async () => {
    const { service, channels } = setUp({ row: channelRow(byHand('off')) });

    await service.updateShared(5, { name: 'Hall' } as never, ADMIN);

    expect(channels.updateShared).toHaveBeenCalledWith(5, { name: 'Hall' }, NOW, { movedOn: false });
  });
});

describe('ChannelConfigService and the libraries somebody sees', () => {
  describe('a new channel', () => {
    const saved = async (events: ChannelEvents, user: RequestUser, visible?: number[]) => {
      const { service, channels } = setUp({ visible });
      await service.createShared(newChannel(events), user);
      return (channels.create.mock.calls[0][1] as { events: ChannelEvents }).events;
    };

    it.each(['requests_and_problems', 'everything'] as const)('names the libraries its maker sees for the preset %s', async (preset) => {
      const events = channelPresetEvents(preset, 'shared');

      expect(await saved(events, MANAGER)).toEqual({ ...events, preset: 'custom', newBooks: [MINE, ALSO_MINE] });
    });

    it('starts without new books for somebody who sees no library', async () => {
      const events = channelPresetEvents('requests_and_problems', 'shared');

      expect(await saved(events, MANAGER, [])).toEqual({ ...events, preset: 'custom', newBooks: 'off' });
    });

    it('keeps a preset without new books, and every one of a superuser', async () => {
      const problems = channelPresetEvents('problems', 'shared');
      const everything = channelPresetEvents('everything', 'shared');

      expect(await saved(problems, MANAGER)).toEqual(problems);
      expect(await saved(everything, ADMIN)).toEqual(everything);
      expect(await saved(byHand('all'), ADMIN)).toEqual(byHand('all'));
    });

    it.each([['all' as const], [[MINE, HIDDEN]], [[HIDDEN]]])('is refused with %j chosen by hand', async (choice) => {
      const { service, channels } = setUp();

      expect(await codeOf(service.createShared(newChannel(byHand(choice)), MANAGER))).toBe('LIBRARY_NOT_VISIBLE');
      expect(channels.create).not.toHaveBeenCalled();
    });

    it('may name any of the libraries they see', async () => {
      expect(await saved(byHand([ALSO_MINE]), MANAGER)).toEqual(byHand([ALSO_MINE]));
    });
  });

  describe('a choice that goes further than what somebody sees', () => {
    const change = (before: ChannelEvents, after: ChannelEvents, user = MANAGER) => {
      const { service } = setUp({ row: channelRow(before) });
      return codeOf(service.updateShared(5, { events: after } as never, user));
    };
    const everything = channelPresetEvents('everything', 'shared');
    /** What the channel had before a preset took over. It counts for nothing. */
    const offWithWideList: ChannelEvents = { ...channelPresetEvents('problems', 'shared'), newBooks: 'all' };

    it.each<[string, ChannelEvents, ChannelEvents]>([
      ['is kept beside another level', byHand('all'), byHand('all', { scanning: 'all' })],
      ['is kept when a preset becomes a choice by hand', everything, byHand('all')],
      ['is kept as a list', byHand([MINE, HIDDEN]), byHand([HIDDEN, MINE], { scanning: 'all' })],
      ['is narrowed from all', byHand('all'), byHand([MINE])],
      ['is narrowed to one they do not see', byHand([MINE, HIDDEN]), byHand([HIDDEN])],
      ['is narrowed to none', byHand([HIDDEN]), byHand('off')],
      ['is left for libraries they see', byHand([HIDDEN]), byHand([MINE, ALSO_MINE])],
    ])('%s', async (_case, before, after) => {
      expect(await change(before, after)).toBe('accepted');
    });

    it.each<[string, ChannelEvents, ChannelEvents]>([
      ['widened to all', byHand([MINE, HIDDEN]), byHand('all')],
      ['widened with a preset', byHand([MINE, HIDDEN]), everything],
      ['widened by one they see', byHand([MINE, HIDDEN]), byHand([MINE, HIDDEN, ALSO_MINE])],
      ['widened by one they do not see', byHand([MINE]), byHand([MINE, HIDDEN])],
      ['turned on again as all', byHand('off'), byHand('all')],
      ['turned on again with a wide list', byHand('off'), byHand([MINE, HIDDEN])],
      ['turned on again with what is still stored under a preset', offWithWideList, byHand('all')],
    ])('cannot be %s', async (_case, before, after) => {
      expect(await change(before, after)).toBe('LIBRARY_NOT_VISIBLE');
      expect(await change(before, after, ADMIN)).toBe('accepted');
    });
  });

  describe('where a channel sends to', () => {
    const move = (events: ChannelEvents, dto: object, user = MANAGER) => {
      const { service, channels } = setUp({ row: channelRow(events) });
      return { channels, answer: service.updateShared(5, dto as never, user) };
    };
    const elsewhere = { webhook: { topic: 'books', url: 'https://mine.example' } };

    it.each([['all' as const], [[HIDDEN]], [[MINE, HIDDEN]]])('cannot be changed by them with %j chosen', async (choice) => {
      const { answer, channels } = move(byHand(choice), elsewhere);

      await expect(answer).rejects.toMatchObject({ response: { errorCode: 'DESTINATION_LOCKED', errorMeta: { field: 'url' } } });
      expect(channels.updateShared).not.toHaveBeenCalled();
    });

    it('can be changed together with a choice that no longer goes further, and not with one that still does', async () => {
      expect(await codeOf(move(byHand('all'), { ...elsewhere, events: byHand([MINE]) }).answer)).toBe('accepted');
      expect(await codeOf(move(byHand([MINE, HIDDEN]), { ...elsewhere, events: byHand([HIDDEN]) }).answer)).toBe('DESTINATION_LOCKED');
    });

    it('can be changed by them otherwise, also when the rest of the choice was deleted, and always by a superuser', async () => {
      expect(await codeOf(move(byHand([MINE]), elsewhere).answer)).toBe('accepted');
      expect(await codeOf(move(byHand('off'), elsewhere).answer)).toBe('accepted');
      expect(await codeOf(move(byHand([MINE, DELETED]), elsewhere).answer)).toBe('accepted');
      expect(await codeOf(move(byHand('all'), elsewhere, ADMIN).answer)).toBe('accepted');
    });

    it('does not stand in the way of anything else, nor of the same place sent along', async () => {
      const { answer, channels } = move(byHand('all'), { name: 'Hall', status: 'off', hideDetails: true, webhook: { topic: 'books' } });

      expect(await codeOf(answer)).toBe('accepted');
      expect(channels.updateShared).toHaveBeenCalledWith(5, expect.objectContaining({ name: 'Hall', status: 'off' }), NOW, { movedOn: false });
    });
  });

  describe('a message about new books', () => {
    const page = (...rows: NotificationDeliveryRow[]) => ({ rows, hasMore: false, counts: { all: rows.length, problems: 0, waiting: 0 } });
    const scanned: ChannelFacts = { library: { id: HIDDEN, name: 'Attic' }, added: 2 };

    it('says nothing in the log about a library whoever asks cannot see', async () => {
      const { service, deliveries, libraryScope } = setUp({ row: channelRow(byHand([MINE])) });
      deliveries.findPage.mockResolvedValue(page(newBooks(HIDDEN), newBooks(MINE), newBooks(DELETED), newBooks(HIDDEN)));

      const { items } = await service.listSharedDeliveries({}, MANAGER);

      expect(items.map(({ outOfSight }) => outOfSight)).toEqual([true, false, true, true]);
      expect(items[0]).toMatchObject({ event: ChannelOnlyEvent.BooksAdded, facts: [], count: 1, status: 'failed' });
      expect(items[1].facts[0].books?.[0].title).toBe('The Moonstone');
      expect(JSON.stringify([items[0], items[2], items[3]])).not.toMatch(/Moonstone|Collins|Attic|\/book/);
      expect(libraryScope.visibleIdsOrAll).toHaveBeenCalledTimes(1);
    });

    it('is whole for a superuser, and so is any other event for everybody', async () => {
      const { service, deliveries } = setUp({ row: channelRow(byHand('all')) });
      deliveries.findPage.mockResolvedValue(page(newBooks(HIDDEN), newBooks(HIDDEN, { event: 'scan_completed', facts: [scanned] })));

      const admin = await service.listSharedDeliveries({}, ADMIN);
      const manager = await service.listSharedDeliveries({}, MANAGER);

      expect(admin.items.map(({ outOfSight, facts }) => [outOfSight, facts.length])).toEqual([
        [false, 1],
        [false, 1],
      ]);
      expect(manager.items[1]).toMatchObject({ outOfSight: false, facts: [scanned] });
    });

    it('says nothing as the last one of the list either', async () => {
      const { service, deliveries } = setUp({ row: channelRow(byHand('all')) });
      deliveries.findLatest.mockResolvedValue(new Map([[5, newBooks(HIDDEN)]]));

      const [forManager, forAdmin] = [await service.listShared(MANAGER), await service.listShared(ADMIN)];

      expect(forManager.channels[0].lastDelivery).toMatchObject({ outOfSight: true, facts: [] });
      expect(JSON.stringify(forManager)).not.toMatch(/Moonstone|Attic/);
      expect(forAdmin.channels[0].lastDelivery).toMatchObject({ outOfSight: false, facts: [{ count: 1 }] });
    });

    it('is not sent again by somebody who cannot see its library, whatever the channel is set to now', async () => {
      const { service, deliveries } = setUp({ row: channelRow(byHand([MINE])) });
      deliveries.findById.mockResolvedValue(newBooks(HIDDEN));
      deliveries.resend.mockResolvedValue(newBooks(HIDDEN, { status: 'waiting' }));

      expect(await codeOf(service.resendShared('a', MANAGER))).toBe('LIBRARY_NOT_VISIBLE');
      expect(deliveries.resend).not.toHaveBeenCalled();
      expect(await codeOf(service.resendShared('a', ADMIN))).toBe('accepted');

      deliveries.findById.mockResolvedValue(newBooks(MINE));
      expect(await codeOf(service.resendShared('a', MANAGER))).toBe('accepted');
    });
  });
});
