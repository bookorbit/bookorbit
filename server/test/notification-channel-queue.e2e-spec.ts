import { randomUUID } from 'crypto';
import { Logger } from '@nestjs/common';
import { and, eq, like } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Client, Pool } from 'pg';
import {
  ChannelOnlyEvent,
  NotificationType,
  Permission,
  channelPresetEvents,
  type ChannelErrorCode,
  type ChannelEvent,
  type ChannelFacts,
  type ChannelService,
  type Locale,
} from '@bookorbit/types';

import * as schema from '../src/db/schema';
import {
  notificationChannels,
  notificationDeliveries,
  type DeliveryAudience,
  type NewNotificationChannelRow,
  type NotificationDeliveryRow,
} from '../src/db/schema';
import type { ChannelAdapter, SendResult } from '../src/modules/notification/channels/channel-adapter';
import type { ChannelAdapterRegistry } from '../src/modules/notification/channels/channel-adapter.registry';
import { ChannelDestinations } from '../src/modules/notification/channels/channel-destinations.service';
import { ChannelDispatcher } from '../src/modules/notification/channels/channel-dispatcher.service';
import { channelGroupKey, groupWindowMs } from '../src/modules/notification/channels/channel-grouping';
import type { ChannelOutgoing } from '../src/modules/notification/channels/channel-outgoing.service';
import { ChannelPauseNotifier } from '../src/modules/notification/channels/channel-pause-notifier.service';
import { ChannelReaderRepository } from '../src/modules/notification/channels/channel-reader.repository';
import { ChannelReaders } from '../src/modules/notification/channels/channel-readers.service';
import { ChannelSignals } from '../src/modules/notification/channels/channel-signals.service';
import { ChannelWorker } from '../src/modules/notification/channels/channel-worker.service';
import { NotificationChannelRepository } from '../src/modules/notification/channels/notification-channel.repository';
import {
  CHANNEL_PLACES,
  MAX_WAITING_PER_CHANNEL,
  NotificationDeliveryRepository,
  type DeliveryOutcome,
  type StartedDelivery,
} from '../src/modules/notification/channels/notification-delivery.repository';
import type { NotifyPayload } from '../src/modules/notification/notification.service';
import { ContentFilterRepository } from '../src/modules/user/content-filter.repository';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const LEASE = MINUTE;
const START = new Date('2026-12-01T08:00:00.000Z');
const at = (ms: number) => new Date(START.getTime() + ms);

const DELIVERED: DeliveryOutcome = { status: 'delivered', responseStatus: 200, errorCode: null, channel: { lastSuccessAt: START } };
const RETRY: DeliveryOutcome = { status: 'waiting', responseStatus: 503, errorCode: 'server_error', channel: {} };
const REJECTED: DeliveryOutcome = { status: 'failed', responseStatus: 400, errorCode: 'bad_request', channel: {} };
const PAUSE: DeliveryOutcome = {
  status: 'failed',
  responseStatus: 410,
  errorCode: 'gone',
  channel: { status: 'paused', pauseReason: 'gone', pausedAt: START },
};

const submitted = {
  event: NotificationType.BookRequestSubmitted,
  scope: { kind: 'permission', permission: Permission.ManageBookRequests },
} as const;
const request = (id: number): ChannelFacts => ({ request: { id, status: 'pending', formats: ['ebook'] }, book: { title: `Book ${id}` } });

/**
 * The queue of notification channels against a real database: what row locks, partial unique
 * indexes and leases do when several events and several workers meet, and what the worker does
 * over days of its own clock. No server, and a service that answers as each test says.
 */
describe('Notification channel queue (e2e)', () => {
  let pool!: Pool;
  let db!: ReturnType<typeof drizzle<typeof schema>>;
  let deliveries!: NotificationDeliveryRepository;
  let channels!: NotificationChannelRepository;
  let readerRows!: ChannelReaderRepository;
  let readers!: ChannelReaders;

  beforeAll(() => {
    pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 20 });
    db = drizzle(pool, { schema });
    deliveries = new NotificationDeliveryRepository(db);
    channels = new NotificationChannelRepository(db, deliveries);
    readerRows = new ChannelReaderRepository(db, new ContentFilterRepository(db));
    readers = new ChannelReaders(readerRows);
  });

  beforeEach(() => db.delete(notificationChannels));

  afterEach(removeReadersAndBooks);

  afterAll(async () => {
    await db.delete(notificationChannels);
    await pool.end();
  });

  async function removeReadersAndBooks(): Promise<void> {
    await db.delete(schema.users).where(like(schema.users.username, 'channels-%'));
    await db.delete(schema.libraries).where(like(schema.libraries.name, 'channels-%'));
    await db.delete(schema.tags).where(like(schema.tags.name, 'channels-%'));
  }

  /** Someone with an account who gets notifications and asks for books, and whatever else is named. */
  async function reader(
    permissions: Permission[] = [],
    { locale, libraries = [], ...values }: Partial<typeof schema.users.$inferInsert> & { locale?: Locale; libraries?: number[] } = {},
  ): Promise<number> {
    const [{ id }] = await db
      .insert(schema.users)
      .values({ username: `channels-${randomUUID()}`, name: 'Reader', passwordHash: 'x', ...values })
      .returning({ id: schema.users.id });
    const all = [Permission.NotificationAccess, Permission.BookRequestAccess, ...permissions];
    await db.insert(schema.userPermissions).values(all.map((permissionName) => ({ userId: id, permissionName })));
    if (locale) await db.insert(schema.userPreferences).values({ userId: id, category: 'locale', data: { locale } });
    if (libraries.length > 0) await db.insert(schema.userLibraryAccess).values(libraries.map((libraryId) => ({ userId: id, libraryId })));
    return id;
  }

  async function library(books: number): Promise<{ libraryId: number; bookIds: number[] }> {
    const [{ libraryId }] = await db
      .insert(schema.libraries)
      .values({ name: `channels-${randomUUID()}` })
      .returning({ libraryId: schema.libraries.id });
    const [{ libraryFolderId }] = await db
      .insert(schema.libraryFolders)
      .values({ libraryId, path: `/channels/${randomUUID()}` })
      .returning({ libraryFolderId: schema.libraryFolders.id });
    const values = Array.from({ length: books }, () => ({ libraryId, libraryFolderId, folderPath: `/channels/${randomUUID()}` }));
    const rows = books === 0 ? [] : await db.insert(schema.books).values(values).returning({ id: schema.books.id });
    return { libraryId, bookIds: rows.map((row) => row.id) };
  }

  /** What the pool is asked while `work` runs. */
  async function queriesOf(work: () => Promise<unknown>): Promise<string[]> {
    const spies = [vi.spyOn(pool, 'query'), vi.spyOn(Client.prototype, 'query')];
    try {
      await work();
      return spies[1].mock.calls.map(([query]) => (typeof query === 'string' ? query : ((query as { text?: string })?.text ?? '')));
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  }

  async function channel(values: Partial<NewNotificationChannelRow> = {}): Promise<number> {
    const [row] = await db
      .insert(notificationChannels)
      .values({ service: 'ntfy', name: 'Test', events: channelPresetEvents('everything', 'shared'), ...values })
      .returning({ id: notificationChannels.id });
    return row.id;
  }

  const enqueue = (
    channelIds: number[],
    now: Date,
    options: { event?: ChannelEvent; facts?: ChannelFacts; grouped?: boolean; recipient?: string; audience?: DeliveryAudience } = {},
  ) => {
    const { event = NotificationType.BookRequestSubmitted, facts = request(1), grouped = true, recipient, audience } = options;
    const groupKey = grouped ? channelGroupKey(event, facts, audience) : null;
    return deliveries.enqueue(
      {
        event,
        windowMs: groupWindowMs(event),
        targets: channelIds.map((channelId) => ({ channelId, facts, groupKey, recipient, audience })),
      },
      now,
    );
  };

  const rowsOf = (channelId: number): Promise<NotificationDeliveryRow[]> =>
    db.select().from(notificationDeliveries).where(eq(notificationDeliveries.channelId, channelId)).orderBy(notificationDeliveries.createdAt);

  const channelRow = async (id: number) => (await db.select().from(notificationChannels).where(eq(notificationChannels.id, id)))[0];

  async function start(channelId: number, now: Date, owner = 'worker'): Promise<StartedDelivery> {
    const taken = await deliveries.takeChannel(owner, LEASE, now);
    expect(taken?.id).toBe(channelId);
    const started = await deliveries.startNext(channelId, owner, LEASE, now);
    if (!started) throw new Error('Nothing to send');
    return started;
  }

  async function send(channelId: number, now: Date, outcome: DeliveryOutcome): Promise<void> {
    const started = await start(channelId, now);
    expect(await deliveries.finish(started, 'worker', outcome, now)).toBe('finished');
    await deliveries.release(channelId, 'worker');
  }

  describe('adding a message', () => {
    it('sends the first one at once', async () => {
      const id = await channel();
      await expect(enqueue([id], START)).resolves.toMatchObject({ added: 1, joined: 0 });

      expect(await rowsOf(id)).toEqual([
        expect.objectContaining({
          status: 'waiting',
          count: 1,
          dueAt: START,
          createdAt: START,
          facts: [request(1)],
          groupKey: 'book_request_submitted',
        }),
      ]);
    });

    it('joins one that waits, and keeps the first five things', async () => {
      const id = await channel();
      for (let index = 1; index <= 7; index += 1) await enqueue([id], at(index), { facts: request(index) });

      const rows = await rowsOf(id);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ count: 7, createdAt: at(1), dueAt: at(1), facts: [1, 2, 3, 4, 5].map(request) });
    });

    it('makes a new one behind a message that is on its way, held back for the window', async () => {
      const id = await channel();
      await enqueue([id], START);
      await start(id, START);
      await enqueue([id], at(1_000), { facts: request(2) });

      const [first, second] = await rowsOf(id);
      expect(first).toMatchObject({ status: 'sending', count: 1 });
      expect(second).toMatchObject({ status: 'waiting', count: 1, dueAt: at(1_000 + 10 * MINUTE), facts: [request(2)] });
    });

    it('holds one back until the window after the last delivery is over', async () => {
      const id = await channel();
      await enqueue([id], START);
      await send(id, at(5_000), DELIVERED);
      await enqueue([id], at(MINUTE), { facts: request(2) });

      const [, second] = await rowsOf(id);
      expect(second).toMatchObject({ status: 'waiting', dueAt: at(5_000 + 10 * MINUTE) });
    });

    it('holds one back also behind a message that was made long before it arrived', async () => {
      const id = await channel();
      await enqueue([id], START);
      await send(id, at(5 * HOUR), DELIVERED);
      await enqueue([id], at(5 * HOUR + MINUTE), { facts: request(2) });

      expect((await rowsOf(id))[1]).toMatchObject({ status: 'waiting', dueAt: at(5 * HOUR + 10 * MINUTE) });
    });

    it('holds nothing back for longer than the window, also after a clock that was a week ahead', async () => {
      const id = await channel();
      await enqueue([id], at(7 * 24 * HOUR));
      await send(id, at(7 * 24 * HOUR), DELIVERED);
      await enqueue([id], START, { facts: request(2) });

      const waiting = (await rowsOf(id)).find((row) => row.status === 'waiting');
      expect(waiting).toMatchObject({ dueAt: at(10 * MINUTE) });
    });

    it.each([
      ['the last one was sent longer ago than the window', DELIVERED, 10 * MINUTE + 1],
      ['the last one failed', REJECTED, 1_000],
    ] as const)('sends at once when %s', async (_, outcome, later) => {
      const id = await channel();
      await enqueue([id], START);
      await send(id, START, outcome);
      await enqueue([id], at(later), { facts: request(2) });

      const [, second] = await rowsOf(id);
      expect(second.dueAt).toEqual(at(later));
    });

    it('never joins messages for a channel that wants every event by itself', async () => {
      const id = await channel({ service: 'webhook' });
      await enqueue([id], START, { grouped: false });
      await enqueue([id], START, { grouped: false, facts: request(2) });

      const rows = await rowsOf(id);
      expect(rows).toHaveLength(2);
      for (const row of rows) expect(row).toMatchObject({ groupKey: null, count: 1, dueAt: START });
    });

    it('keeps libraries apart and adds up what is counted', async () => {
      const id = await channel();
      const failed = (library: number) =>
        enqueue([id], START, { event: NotificationType.ScanFailed, facts: { library: { id: library, name: `Library ${library}` } } });
      await failed(1);
      await failed(1);
      await failed(2);
      const added = (count: number, title: string) =>
        enqueue([id], START, { event: ChannelOnlyEvent.BooksAdded, facts: { library: { id: 1, name: 'Library 1' }, count, books: [{ title }] } });
      await added(3, 'One');
      await added(4, 'Two');

      const rows = await rowsOf(id);
      expect(
        rows.map(({ groupKey, count, facts }) => ({ groupKey, count, facts })).sort((a, b) => (a.groupKey ?? '').localeCompare(b.groupKey ?? '')),
      ).toEqual([
        {
          groupKey: 'books_added:1',
          count: 2,
          facts: [{ library: { id: 1, name: 'Library 1' }, count: 7, books: [{ title: 'One' }, { title: 'Two' }] }],
        },
        { groupKey: 'scan_failed:1', count: 2, facts: [{ library: { id: 1, name: 'Library 1' } }] },
        { groupKey: 'scan_failed:2', count: 1, facts: [{ library: { id: 2, name: 'Library 2' } }] },
      ]);
    });

    it('holds a scan that fails again back for three hours', async () => {
      const id = await channel();
      const facts = { library: { id: 1, name: 'Comics' } };
      await enqueue([id], START, { event: NotificationType.ScanFailed, facts });
      await send(id, START, DELIVERED);
      for (let index = 1; index <= 4; index += 1) await enqueue([id], at(index * 15 * MINUTE), { event: NotificationType.ScanFailed, facts });

      const [, second] = await rowsOf(id);
      expect(second).toMatchObject({ count: 4, dueAt: at(3 * HOUR) });
    });

    it('gives every address of an email channel a message of its own', async () => {
      const id = await channel({ service: 'email' });
      for (const recipient of ['a@example.com', 'b@example.com', 'a@example.com']) await enqueue([id], START, { recipient });

      const rows = await rowsOf(id);
      expect(rows.map(({ recipient, count }) => [recipient, count]).sort()).toEqual([
        ['a@example.com', 2],
        ['b@example.com', 1],
      ]);
    });

    it('drops the oldest message above the cap, and counts it', async () => {
      const id = await channel({ service: 'webhook' });
      await db.insert(notificationDeliveries).values(
        Array.from({ length: MAX_WAITING_PER_CHANNEL }, (_, index) => ({
          channelId: id,
          event: NotificationType.BookRequestSubmitted,
          facts: [request(index)],
          dueAt: at(index),
          createdAt: at(index),
        })),
      );
      const { overflow } = await enqueue([id], at(HOUR), { grouped: false });

      expect(overflow).toEqual(new Map([[id, 1]]));
      const dropped = await db.select().from(notificationDeliveries).where(eq(notificationDeliveries.status, 'dropped'));
      expect(dropped).toEqual([expect.objectContaining({ createdAt: START, errorCode: 'queue_full', finishedAt: at(HOUR) })]);
      expect(await channelRow(id)).toMatchObject({ skippedCount: 1, status: 'active' });
    });
  });

  describe('several at once', () => {
    it('puts events that happen together into one message, and loses none', async () => {
      const id = await channel();
      await Promise.all(Array.from({ length: 25 }, (_, index) => enqueue([id], START, { facts: request(index + 1) })));

      const rows = await rowsOf(id);
      expect(rows).toHaveLength(1);
      expect(rows[0].count).toBe(25);
      expect(rows[0].facts).toHaveLength(5);
    });

    it('puts events for the same channels, named in any order, into all of them', async () => {
      const ids = [await channel(), await channel(), await channel()];
      await Promise.all(
        Array.from({ length: 30 }, (_, index) => enqueue(index % 2 ? ids : [...ids].reverse(), START, { facts: request(index + 1) })),
      );

      for (const id of ids) expect((await rowsOf(id)).map((row) => row.count)).toEqual([30]);
    });

    it('locks channels by their ids, not as they lie in the table, so that two events never wait for each other', async () => {
      // In an empty table the first row lies first, here the one with the higher id.
      await db.execute('truncate notification_channels cascade');
      const [first, second] = [1_000_001, 1_000_002];
      for (const id of [second, first]) await channel({ id });
      // An index would give them in the order of their ids by chance.
      const asTheyLie = new Pool({ connectionString: process.env.DATABASE_URL, max: 1, options: '-c enable_indexscan=off -c enable_bitmapscan=off' });
      try {
        const { event, secondIsFree } = await whileLocked(first, async () => {
          const event = new NotificationDeliveryRepository(drizzle(asTheyLie, { schema })).enqueue(
            {
              event: NotificationType.ScanFailed,
              windowMs: 0,
              targets: [first, second].map((channelId) => ({ channelId, facts: {}, groupKey: 'a' })),
            },
            START,
          );
          await waitUntilBlocked();
          const other = await pool.query('select 1 from notification_channels where id = $1 for update skip locked', [second]);
          return { event, secondIsFree: other.rowCount === 1 };
        });
        await expect(event).resolves.toMatchObject({ added: 2 });
        expect(secondIsFree).toBe(true);
      } finally {
        await asTheyLie.end();
      }
    });

    it('waits for a channel somebody holds, but not for ever, and still reaches the others', { timeout: 20_000 }, async () => {
      const [stuck, healthy] = [await channel(), await channel()];
      const { event } = await whileLocked(stuck, async () => {
        const event = enqueue([stuck, healthy], START);
        await waitUntilBlocked();
        return { event };
      });
      await expect(event).resolves.toMatchObject({ added: 2, stuck: [] });

      await whileLocked(stuck, () =>
        expect(orBlocked(enqueue([stuck, healthy], at(1), { facts: request(2) }), 10_000)).resolves.toMatchObject({
          added: 0,
          joined: 1,
          skipped: 1,
          stuck: [stuck],
        }),
      );
      expect([(await rowsOf(stuck))[0].count, (await rowsOf(healthy))[0].count]).toEqual([1, 2]);
    });

    it('is not lost in a deadlock with somebody who locks the channels the other way round', { timeout: 20_000 }, async () => {
      const [first, second] = [await channel(), await channel()];
      const client = await pool.connect();
      try {
        const lock = (id: number) => client.query('select 1 from notification_channels where id = $1 for update', [id]);
        await client.query('begin');
        await lock(second);
        const event = enqueue([first, second], START);
        await waitUntilBlocked();
        // The event has waited longer, so it is the one the database gives up.
        await lock(first);
        await client.query('commit');
        await expect(event).resolves.toMatchObject({ added: 2, stuck: [] });
      } finally {
        client.release();
      }
    });

    it('takes a thousand events at once from the lane, loses none, and leaves room for other queries', { timeout: 60_000 }, async () => {
      for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
      const ids = [await channel(), await channel(), await channel()];
      const registry = { find: () => ({ groups: true }) } as unknown as ChannelAdapterRegistry;
      const dispatcher = new ChannelDispatcher(channels, deliveries, registry, readers, new ChannelSignals(), () => START);
      const calledAt = performance.now();
      for (let index = 1; index <= 1_000; index += 1) dispatcher.dispatch({ ...submitted, facts: request(index) });
      expect(performance.now() - calledAt).toBeLessThan(500);

      let slowest = 0;
      let running = true;
      const lane = dispatcher.idle().finally(() => (running = false));
      while (running) {
        const askedAt = performance.now();
        await pool.query('select 1');
        slowest = Math.max(slowest, performance.now() - askedAt);
      }
      await lane;
      vi.restoreAllMocks();

      expect(slowest).toBeLessThan(500);
      for (const id of ids) {
        const [row, ...others] = await rowsOf(id);
        expect(others).toEqual([]);
        expect(row.count).toBe(1_000);
        expect(row.facts.map((facts) => facts.request?.id)).toEqual([1, 2, 3, 4, 5]);
      }
    });

    it('loses nothing when events meet a message that is put back', async () => {
      const id = await channel();
      await enqueue([id], START);
      for (let round = 0; round < 15; round += 1) {
        const started = await start(id, at(HOUR));
        await Promise.all([
          enqueue([id], START, { facts: request(100 + round) }),
          deliveries.finish(started, 'worker', RETRY, START),
          enqueue([id], START, { facts: request(200 + round) }),
        ]);
        await deliveries.release(id, 'worker');
        const rows = await rowsOf(id);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ status: 'waiting', count: 1 + (round + 1) * 2 });
      }
    });

    it('still reaches the others when one channel is deleted, paused or switched off in the middle', async () => {
      const [healthy, deleted, paused, off] = [await channel(), await channel(), await channel(), await channel()];
      const client = await pool.connect();
      try {
        await client.query('begin');
        await client.query('delete from notification_channels where id = $1', [deleted]);
        await client.query(`update notification_channels set status = 'paused' where id = $1`, [paused]);
        await client.query(`update notification_channels set status = 'off' where id = $1`, [off]);
        // Waits for the three rows, and then finds them gone or no longer active.
        const event = enqueue([healthy, deleted, paused, off], START);
        await waitUntilBlocked();
        await client.query('commit');
        await expect(event).resolves.toMatchObject({ added: 1, skipped: 3 });
      } finally {
        client.release();
      }
      expect(await rowsOf(healthy)).toHaveLength(1);
      expect(await db.select().from(notificationDeliveries)).toHaveLength(1);
    });

    it('never gives one channel to two workers', async () => {
      const ids = await Promise.all(Array.from({ length: 5 }, () => channel()));
      await enqueue(ids, START);
      const taken = await Promise.all(Array.from({ length: 20 }, (_, index) => deliveries.takeChannel(`worker-${index}`, LEASE, START)));

      const held = taken.filter((row) => row !== null).map((row) => row.id);
      expect(new Set(held).size).toBe(held.length);
      // `skip locked` may pass over a free channel in a crowd; the next look finds it.
      for (;;) {
        const next = await deliveries.takeChannel('late', LEASE, START);
        if (!next) break;
        held.push(next.id);
      }
      expect(held.sort((a, b) => a - b)).toEqual([...ids].sort((a, b) => a - b));
    });
  });

  describe('taking a channel', () => {
    it('passes over a channel that somebody has just locked, instead of waiting for it', async () => {
      const [locked, free] = [await channel(), await channel()];
      await enqueue([locked], at(-HOUR));
      await enqueue([free], START);
      const { taken } = await whileLocked(locked, async () => {
        const taken = deliveries.takeChannel('a', LEASE, START);
        await expect(orBlocked(taken, 2_000)).resolves.toMatchObject({ id: free });
        return { taken };
      });
      await taken;
    });

    it('lets a worker that lost its channel start nothing any more', async () => {
      const id = await channel({ service: 'webhook' });
      for (const facts of [request(1), request(2), request(3)]) await enqueue([id], START, { facts, grouped: false });
      await start(id, START, 'slow');
      expect((await deliveries.takeChannel('next', LEASE, at(LEASE + 1)))?.id).toBe(id);

      await expect(deliveries.startNext(id, 'slow', LEASE, at(LEASE + 2))).resolves.toBeNull();
      expect((await rowsOf(id)).every((row) => row.status === 'waiting')).toBe(true);
      await expect(deliveries.startNext(id, 'next', LEASE, at(LEASE + 2))).resolves.not.toBeNull();
    });

    it('starts with the oldest due message, and leaves out what is not due, failing, held or not active', async () => {
      const later = await channel();
      const first = await channel();
      const failing = await channel({ nextAttemptAt: at(HOUR) });
      const held = await channel({ leaseOwner: 'other', leaseUntil: at(HOUR) });
      const paused = await channel();
      await enqueue([failing, held, paused], at(-HOUR));
      await db.update(notificationChannels).set({ status: 'paused' }).where(eq(notificationChannels.id, paused));
      await enqueue([first], at(-MINUTE));
      await enqueue([later], START);

      expect((await deliveries.takeChannel('a', LEASE, START))?.id).toBe(first);
      expect((await deliveries.takeChannel('b', LEASE, START))?.id).toBe(later);
      await expect(deliveries.takeChannel('c', LEASE, START)).resolves.toBeNull();
      await expect(deliveries.hasOpen()).resolves.toBe(true);
    });

    it('lets the others go first after a turn', async () => {
      const busy = await channel();
      const quiet = await channel();
      await enqueue([busy], at(-HOUR));
      await enqueue([quiet], START);

      expect((await deliveries.takeChannel('a', LEASE, START, { served: [busy] }))?.id).toBe(quiet);
      expect((await deliveries.takeChannel('b', LEASE, START, { served: [busy] }))?.id).toBe(busy);
    });

    /** Who gets a place, one after the other, until nobody does. */
    async function takeAll(now: Date, limits?: ReadonlyMap<ChannelService, number>): Promise<number[]> {
      const taken: number[] = [];
      for (;;) {
        const next = await deliveries.takeChannel(`worker-${taken.length}`, LEASE, now, { limits });
        if (!next) return taken;
        taken.push(next.id);
      }
    }

    it('leaves those that fail for last, the one that is overdue the longest first, and never gives them more than half of the places', async () => {
      const failing: number[] = [];
      for (const minute of [3, 1, 6, 2, 5, 4]) failing.push(await channel({ failingSince: at(-HOUR), nextAttemptAt: at(-minute * MINUTE) }));
      const working = [await channel(), await channel()];
      await enqueue(failing, at(-HOUR));
      await enqueue(working, START);

      expect(await takeAll(START)).toEqual([...working, failing[2], failing[4], failing[5], failing[0]]);
      const late = await channel();
      await enqueue([late], START);
      expect(await takeAll(START)).toEqual([late]);
      await deliveries.release(failing[2], 'worker-2');
      expect(await takeAll(START)).toHaveLength(1);
    });

    it('has two places for one shared channel and all that use it, and one for a reader', async () => {
      const base = await channel({ openToReaders: true });
      const users: number[] = [];
      for (let index = 0; index < 5; index += 1) users.push(await channel({ userId: await reader(), baseChannelId: base, usesShared: true }));
      const userId = await reader();
      const own = [await channel({ userId }), await channel({ userId }), await channel({ userId })];
      const other = await channel();
      await enqueue([...users, base], at(-HOUR));
      await enqueue(own, at(-MINUTE));
      await enqueue([other], START);

      const taken = await takeAll(START);
      expect(taken).toHaveLength(4);
      expect(taken.filter((id) => id === base || users.includes(id))).toHaveLength(2);
      expect(taken).toEqual(expect.arrayContaining([own[0], other]));
    });

    it('keeps to the number of a service that has its own', async () => {
      const ntfy = [await channel(), await channel(), await channel()];
      const webhook = await channel({ service: 'webhook' });
      await enqueue([...ntfy, webhook], START);
      expect((await takeAll(START, new Map([['ntfy', 2]]))).sort((a, b) => a - b)).toEqual([ntfy[0], ntfy[1], webhook]);
    });

    it('counts the places of every server, also when they look at the same moment', async () => {
      const base = await channel({ openToReaders: true });
      const users = await Promise.all(
        Array.from({ length: 10 }, async () => channel({ userId: await reader(), baseChannelId: base, usesShared: true })),
      );
      await enqueue(users, START);
      const taken = await Promise.all(Array.from({ length: 10 }, (_, index) => deliveries.takeChannel(`server-${index}`, LEASE, START)));
      expect(taken.filter((row) => row !== null)).toHaveLength(2);
    });

    it('counts no place of a server that is gone', async () => {
      const base = await channel({ openToReaders: true });
      const users = [base, await channel({ userId: await reader(), baseChannelId: base, usesShared: true })];
      await enqueue(users, START);
      expect(await takeAll(START)).toHaveLength(2);

      expect(await takeAll(at(LEASE - 1))).toEqual([]);
      expect(await takeAll(at(LEASE + 1))).toHaveLength(2);
    });

    it('takes a lapsed lease again, and the message it left behind goes out', async () => {
      const id = await channel();
      await enqueue([id], START);
      const lost = await start(id, START, 'dead');
      await enqueue([id], at(1_000), { facts: request(2) });
      await expect(deliveries.takeChannel('next', LEASE, at(LEASE - 1))).resolves.toBeNull();

      expect((await deliveries.takeChannel('next', LEASE, at(LEASE + 1)))?.leaseOwner).toBe('next');
      const again = await deliveries.startNext(id, 'next', LEASE, at(LEASE + 1));
      // The same id, so a webhook can tell that it is the same message.
      expect(again?.delivery).toMatchObject({ id: lost.delivery.id, tries: 2, count: 2, facts: [request(1), request(2)] });

      // The worker that was thought dead comes back: it has nothing to say about the channel any more.
      await expect(deliveries.startNext(id, 'dead', LEASE, at(LEASE + 2))).resolves.toBeNull();
      await expect(deliveries.finish(lost, 'dead', PAUSE, at(LEASE + 2))).resolves.toBe('lost');
      await deliveries.release(id, 'dead');
      expect(await channelRow(id)).toMatchObject({ status: 'active', leaseOwner: 'next' });
    });
  });

  describe('finishing', () => {
    it('merges a message that is tried again with a newer one of its key', async () => {
      const id = await channel();
      await enqueue([id], START);
      const started = await start(id, START);
      await enqueue([id], at(1_000), { facts: request(2) });
      await enqueue([id], at(2_000), { facts: request(3) });

      await expect(deliveries.finish(started, 'worker', RETRY, at(3_000))).resolves.toBe('finished');

      expect(await rowsOf(id)).toEqual([
        expect.objectContaining({
          id: started.delivery.id,
          status: 'waiting',
          count: 3,
          tries: 1,
          dueAt: START,
          responseStatus: 503,
          errorCode: 'server_error',
          finishedAt: null,
          facts: [request(1), request(2), request(3)],
        }),
      ]);
    });

    it('keeps addresses apart when it merges', async () => {
      const id = await channel({ service: 'email' });
      await enqueue([id], START, { recipient: 'a@example.com' });
      const started = await start(id, START);
      await enqueue([id], at(1), { recipient: 'b@example.com' });
      await deliveries.finish(started, 'worker', RETRY, at(2));

      expect((await rowsOf(id)).map(({ recipient, count }) => [recipient, count])).toEqual([
        ['a@example.com', 1],
        ['b@example.com', 1],
      ]);
    });

    it('fails everything that waits when the channel is paused', async () => {
      const id = await channel();
      await enqueue([id], START);
      const started = await start(id, START);
      await enqueue([id], at(1), { event: NotificationType.BookRequestFailed });
      await deliveries.finish(started, 'worker', PAUSE, at(2));

      for (const row of await rowsOf(id)) expect(row).toMatchObject({ status: 'failed', errorCode: 'gone', finishedAt: at(2) });
      expect(await channelRow(id)).toMatchObject({ status: 'paused', pauseReason: 'gone' });
    });

    it('does not hold a failure against a channel that was changed meanwhile', async () => {
      const id = await channel();
      await enqueue([id], START);
      const started = await start(id, START);
      await channels.updateShared(id, { config: { topic: 'new' } }, at(1));

      await expect(deliveries.finish(started, 'worker', PAUSE, at(2))).resolves.toBe('changed');
      expect(await channelRow(id)).toMatchObject({ status: 'active', pauseReason: null, config: { topic: 'new' } });
      expect(await rowsOf(id)).toEqual([expect.objectContaining({ status: 'waiting', dueAt: START })]);
    });

    it('drops a message that would have to wait on a channel that was switched off', async () => {
      const id = await channel();
      await enqueue([id], START);
      const started = await start(id, START);
      await enqueue([id], at(1));
      await channels.updateShared(id, { status: 'off' }, at(2));
      await deliveries.finish(started, 'worker', RETRY, at(3));

      for (const row of await rowsOf(id)) expect(row).toMatchObject({ status: 'dropped', errorCode: 'switched_off' });
    });

    it.each([
      ['within its lease', MINUTE / 2],
      ['after it', LEASE + 1],
    ])('leaves nothing on its way when a worker died and the channel is switched off %s', async (_, later) => {
      const id = await channel();
      await enqueue([id], START);
      await start(id, START, 'dead');
      await channels.updateShared(id, { status: 'off' }, at(later));
      expect(await rowsOf(id)).toEqual([expect.objectContaining({ status: 'dropped', errorCode: 'switched_off', finishedAt: at(later) })]);

      // It does not go out when somebody switches the channel on months later, and the clean-up takes it.
      const months = 60 * 24 * HOUR;
      await channels.updateShared(id, { status: 'active' }, at(months));
      await expect(deliveries.takeChannel('next', LEASE, at(months))).resolves.toBeNull();
      await expect(deliveries.deleteFinishedBefore(at(months - HOUR), 10)).resolves.toBe(1);
    });

    it('does not bring a message back that was given up when the channel went off and on again during the send', async () => {
      const id = await channel();
      await enqueue([id], START);
      const started = await start(id, START);
      await channels.updateShared(id, { status: 'off' }, at(1));
      await channels.updateShared(id, { status: 'active' }, at(2));

      await expect(deliveries.finish(started, 'worker', RETRY, at(3))).resolves.toBe('changed');
      expect(await rowsOf(id)).toEqual([expect.objectContaining({ status: 'dropped', errorCode: 'switched_off', finishedAt: at(1) })]);
    });

    it('writes down that a message arrived, also when its channel was switched off meanwhile', async () => {
      const id = await channel();
      await enqueue([id], START);
      const started = await start(id, START);
      await channels.updateShared(id, { status: 'off' }, at(1));

      await expect(deliveries.finish(started, 'worker', DELIVERED, at(2))).resolves.toBe('changed');
      expect(await rowsOf(id)).toEqual([expect.objectContaining({ status: 'delivered', errorCode: null, responseStatus: 200, finishedAt: at(2) })]);
      expect(await channelRow(id)).toMatchObject({ status: 'off' });
    });

    it('ends the back-off when a message arrives, also when the channel was changed meanwhile, but keeps the new settings', async () => {
      const id = await channel({ config: { topic: 'old' }, failingSince: START, failedTries: 7, rejectedInARow: 3 });
      await enqueue([id], START);
      const started = await start(id, START);
      await channels.updateShared(id, { name: 'Renamed', config: { topic: 'new' } }, at(1));
      const works = { failingSince: null, failedTries: 0, nextAttemptAt: null, rejectedInARow: 0, lastSuccessAt: at(2) };

      await deliveries.finish(started, 'worker', { ...DELIVERED, channel: { ...works, config: { topic: 'old', pictures: false } } }, at(2));
      expect(await channelRow(id)).toMatchObject({ ...works, name: 'Renamed', config: { topic: 'new' } });
    });
  });

  describe('changing a channel', () => {
    it('drops what waits for an event that was taken away, and nothing else', async () => {
      const id = await channel();
      await enqueue([id], START);
      await enqueue([id], START, { event: NotificationType.ScanFailed, facts: { library: { id: 1, name: 'Comics' } } });
      await channels.updateShared(id, { events: channelPresetEvents('problems', 'shared') }, at(1));

      const byEvent = Object.fromEntries((await rowsOf(id)).map((row) => [row.event, row.status]));
      expect(byEvent).toEqual({ book_request_submitted: 'dropped', scan_failed: 'waiting' });
    });

    it('starts a paused channel with a clean slate', async () => {
      const id = await channel({
        status: 'paused',
        pauseReason: 'gone',
        pausedAt: START,
        failingSince: START,
        failedTries: 9,
        nextAttemptAt: at(HOUR),
        rejectedInARow: 5,
      });

      await expect(channels.restartShared(id, at(1))).resolves.toBe(true);
      await expect(channels.restartShared(id, at(2))).resolves.toBe(false);
      expect(await channelRow(id)).toMatchObject({
        status: 'active',
        pauseReason: null,
        pausedAt: null,
        failingSince: null,
        failedTries: 0,
        nextAttemptAt: null,
        rejectedInARow: 0,
      });
    });

    it('never makes more shared channels than allowed, also when they are saved together', async () => {
      const values = { service: 'ntfy', name: 'Test', events: channelPresetEvents('problems', 'shared') } as const;
      const made = await Promise.all(Array.from({ length: 8 }, () => channels.create(null, values, 3)));

      expect(made.filter((row) => row !== 'limit')).toHaveLength(3);
      expect(await channels.findAll(null)).toHaveLength(3);
    });
  });

  describe('who may hear of it', () => {
    it('reads everybody with one query: their rights, their language, and who can open the library', async () => {
      const { libraryId } = await library(0);
      const inside = await reader([Permission.ManageLibraries], { libraries: [libraryId], locale: 'de' });
      const outside = await reader([Permission.ManageLibraries]);
      const admin = await reader([], { isSuperuser: true, settings: { showBookRequests: false } });
      const switchedOff = await reader([Permission.ManageLibraries], { libraries: [libraryId], active: false });
      const all = [inside, outside, admin, switchedOff];

      let found: Awaited<ReturnType<typeof readerRows.findActive>> = [];
      expect(await queriesOf(async () => (found = await readerRows.findActive(all)))).toHaveLength(1);
      expect(found.sort((a, b) => a.id - b.id)).toEqual([
        {
          id: inside,
          isSuperuser: false,
          permissions: expect.arrayContaining([Permission.NotificationAccess, Permission.ManageLibraries]),
          showBookRequests: true,
          locale: 'de',
          restricted: false,
          hiddenLibraryIds: [],
        },
        expect.objectContaining({ id: outside, showBookRequests: true, locale: 'en' }),
        expect.objectContaining({ id: admin, isSuperuser: true, showBookRequests: false }),
      ]);
      expect(new Set((await readerRows.findActive(all, libraryId)).map(({ id }) => id))).toEqual(new Set([inside, admin]));
    });

    it('knows whose books are restricted, but not for an admin, and which libraries somebody hides from their shelves', async () => {
      const { libraryId } = await library(0);
      const hides = await reader([], { settings: { libraryVisibility: { hidden: { shelves: [libraryId], stats: [libraryId + 1] } } } });
      const broken = await reader([], { settings: { libraryVisibility: { hidden: 'all' } } });
      const [byTag, byGenre, admin] = [await reader(), await reader(), await reader([], { isSuperuser: true })];
      const name = `channels-${randomUUID()}`;
      const [{ tagId }] = await db.insert(schema.tags).values({ name }).returning({ tagId: schema.tags.id });
      const [{ genreId }] = await db.insert(schema.genres).values({ name }).returning({ genreId: schema.genres.id });
      await db.insert(schema.userContentFilterTags).values([byTag, admin].map((userId) => ({ userId, filterType: 'exclude' as const, tagId })));
      await db.insert(schema.userContentFilterGenres).values({ userId: byGenre, filterType: 'include', genreId });

      const found = await readerRows.findActive([hides, broken, byTag, byGenre, admin]);
      expect(new Map(found.map((row) => [row.id, [row.restricted, row.hiddenLibraryIds]]))).toEqual(
        new Map([
          [hides, [false, [libraryId]]],
          [broken, [false, []]],
          [byTag, [true, []]],
          [byGenre, [true, []]],
          [admin, [false, []]],
        ]),
      );
      await db.delete(schema.genres).where(eq(schema.genres.id, genreId));
    });

    it('opens the books of a reader as the app does: by library, and by what an admin hides from them', async () => {
      const [mine, other] = [await library(3), await library(1)];
      const id = await reader([], { libraries: [mine.libraryId] });
      const [{ tagId }] = await db
        .insert(schema.tags)
        .values({ name: `channels-${randomUUID()}` })
        .returning({ tagId: schema.tags.id });
      await db.insert(schema.bookTags).values({ bookId: mine.bookIds[1], tagId });
      await db.insert(schema.userContentFilterTags).values({ userId: id, filterType: 'exclude', tagId });
      const all = [...mine.bookIds, ...other.bookIds, 2_000_000_000];

      await expect(readerRows.findOpenBooks({ id, isSuperuser: false }, all)).resolves.toEqual(new Set([mine.bookIds[0], mine.bookIds[2]]));
      await expect(readerRows.findOpenBooks({ id, isSuperuser: true }, all)).resolves.toEqual(new Set([...mine.bookIds, ...other.bookIds]));
    });

    it('leaves out libraries the reader cannot open', async () => {
      const [mine, other] = [await library(0), await library(0)];
      const id = await reader([], { libraries: [mine.libraryId] });
      await reader([], { libraries: [other.libraryId] });
      const both = [mine.libraryId, other.libraryId];
      await expect(readerRows.findOpenLibraries({ id, isSuperuser: false }, both)).resolves.toEqual(new Set([mine.libraryId]));
      await expect(readerRows.findOpenLibraries({ id, isSuperuser: true }, both)).resolves.toEqual(new Set(both));
    });

    it('asks as much for two hundred readers as for one', { timeout: 60_000 }, async () => {
      for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
      const registry = { find: () => ({ groups: true }) } as unknown as ChannelAdapterRegistry;
      const dispatcher = new ChannelDispatcher(channels, deliveries, registry, readers, new ChannelSignals(), () => START);
      const ready = { event: NotificationType.BookRequestAvailable, facts: request(1), scope: { kind: 'all' } } as const;
      const announce = async () => {
        dispatcher.dispatch(ready);
        await dispatcher.idle();
      };

      await announce();
      expect(await queriesOf(announce)).toEqual([]);

      await channel({ userId: await reader() });
      await new Promise((resolve) => setTimeout(resolve, 0));
      const again = new ChannelDispatcher(channels, deliveries, registry, readers, new ChannelSignals(), () => START);
      const forOne = await queriesOf(async () => {
        again.dispatch(ready);
        await again.idle();
      });
      const ids = await Promise.all(Array.from({ length: 199 }, () => reader()));
      await db
        .insert(notificationChannels)
        .values(ids.map((userId) => ({ service: 'ntfy' as const, name: 'Test', userId, events: channelPresetEvents('everything', 'personal') })));
      await db.delete(notificationDeliveries);
      const more = new ChannelDispatcher(channels, deliveries, registry, readers, new ChannelSignals(), () => START);
      const forAll = await queriesOf(async () => {
        more.dispatch(ready);
        await more.idle();
      });
      expect(await db.select().from(notificationDeliveries)).toHaveLength(200);
      expect(forAll).toHaveLength(forOne.length);
      vi.restoreAllMocks();
    });

    it('never joins what somebody hears as an approver with what is their own', async () => {
      const id = await channel({ userId: await reader([Permission.ManageBookRequests]) });
      const event = NotificationType.BookRequestNeedsRelease;
      await enqueue([id], START, { event, facts: request(1) });
      await enqueue([id], START, { event, facts: request(2), audience: { permission: Permission.ManageBookRequests } });
      await enqueue([id], START, { event, facts: request(3), audience: { permission: Permission.ManageBookRequests } });
      const rows = await rowsOf(id);
      expect(rows.map(({ count, audience }) => [count, audience]).sort()).toEqual([
        [1, null],
        [2, { permission: 'manage_book_requests' }],
      ]);
    });
  });

  describe('a shared channel and those that use it', () => {
    async function sharedWithUsers(count: number, values: Partial<NewNotificationChannelRow> = {}): Promise<{ base: number; users: number[] }> {
      const base = await channel({ openToReaders: true });
      const users: number[] = [];
      for (let index = 0; index < count; index += 1) {
        users.push(await channel({ userId: await reader(), baseChannelId: base, usesShared: true, ...values }));
      }
      return { base, users };
    }

    it.each(['closed', 'deleted'] as const)('pauses them when it is %s, fails what waits, and names those that were running', async (how) => {
      const { base, users } = await sharedWithUsers(3);
      const [running, off, paused] = users;
      const bystander = await channel({ userId: await reader() });
      await enqueue([running, bystander], START);
      await db.update(notificationChannels).set({ status: 'off' }).where(eq(notificationChannels.id, off));
      await db.update(notificationChannels).set({ status: 'paused', pauseReason: 'timed_out' }).where(eq(notificationChannels.id, paused));

      const result = how === 'closed' ? await channels.updateShared(base, { openToReaders: false }, at(1)) : await channels.deleteShared(base, at(1));
      expect(result?.paused.map(({ id }) => id)).toEqual([running]);
      const baseChannelId = how === 'closed' ? base : null;
      const stopped = { status: 'paused', pauseReason: 'base_unavailable', pausedAt: at(1), usesShared: true, baseChannelId };
      expect(await channelRow(running)).toMatchObject(stopped);
      expect(await channelRow(paused)).toMatchObject(stopped);
      expect(await channelRow(off)).toMatchObject({ status: 'off', usesShared: true, baseChannelId });
      expect(await rowsOf(running)).toEqual([expect.objectContaining({ status: 'failed', errorCode: 'base_unavailable', finishedAt: at(1) })]);
      expect(await channelRow(bystander)).toMatchObject({ status: 'active' });
      expect((await rowsOf(bystander))[0]).toMatchObject({ status: 'waiting' });
      expect((await channelRow(base)) === undefined).toBe(how === 'deleted');
    });

    it('starts them again when it is opened again, but none that had stopped for another reason', async () => {
      const { base, users } = await sharedWithUsers(2);
      await db.update(notificationChannels).set({ status: 'paused', pauseReason: 'forbidden' }).where(eq(notificationChannels.id, users[1]));
      const [first] = users;
      await db.update(notificationChannels).set({ status: 'off' }).where(eq(notificationChannels.id, base));
      await channels.updateShared(base, { name: 'Renamed' }, at(1));
      expect(await channelRow(first)).toMatchObject({ status: 'active' });

      const third = await channel({ userId: await reader(), baseChannelId: base, usesShared: true });
      await channels.updateShared(base, { openToReaders: false }, at(2));
      await db.update(notificationChannels).set({ pauseReason: 'forbidden' }).where(eq(notificationChannels.id, third));
      await channels.updateShared(base, { openToReaders: true }, at(3));
      expect(await channelRow(first)).toMatchObject({ status: 'active', pauseReason: null, pausedAt: null });
      expect(await channelRow(third)).toMatchObject({ status: 'paused', pauseReason: 'forbidden' });
      // An address that was corrected may be what the others were waiting for as well, also while the shared one is off.
      await channels.updateShared(base, { config: { topic: 'new' } }, at(4), { movedOn: true });
      expect(await channelRow(third)).toMatchObject({ status: 'active', pauseReason: null });
    });

    it.each<[string, (base: number) => Promise<unknown>]>([
      ['a test that arrived', (base) => channels.restartShared(base, at(1))],
      ['the switch', (base) => channels.updateShared(base, { status: 'active' }, at(1))],
      ['a corrected address', (base) => channels.updateShared(base, { config: { topic: 'new' } }, at(1), { movedOn: true })],
    ])('starts them again after %s, but not what is wrong with their own part', async (_, startAgain) => {
      const { base, users } = await sharedWithUsers(6);
      const [silent, trying, refused, tooLarge, unreadable, off] = users;
      const stopped = (pauseReason: ChannelErrorCode) => ({ status: 'paused', pauseReason, pausedAt: START, failingSince: START }) as const;
      const states: [number, Partial<NewNotificationChannelRow>][] = [
        [base, stopped('timed_out')],
        [silent, stopped('timed_out')],
        [trying, { failingSince: START, failedTries: 3, nextAttemptAt: at(HOUR) }],
        [refused, stopped('bad_request')],
        [tooLarge, stopped('too_large')],
        [unreadable, stopped('secret_unreadable')],
        [off, { status: 'off' }],
      ];
      for (const [id, values] of states) await db.update(notificationChannels).set(values).where(eq(notificationChannels.id, id));
      const statuses = async () => (await Promise.all(users.map(channelRow))).map(({ status }) => status);

      await channels.updateShared(base, { name: 'Renamed' }, at(1));
      expect(await statuses()).toEqual(['paused', 'active', 'paused', 'paused', 'paused', 'off']);

      await startAgain(base);
      expect(await statuses()).toEqual(['active', 'active', 'paused', 'paused', 'paused', 'off']);
      const running = { pauseReason: null, pausedAt: null, failingSince: null, failedTries: 0, nextAttemptAt: null };
      expect(await channelRow(silent)).toMatchObject(running);
      expect(await channelRow(trying)).toMatchObject(running);
    });

    it('starts none of them while it is closed to readers', async () => {
      const { base, users } = await sharedWithUsers(1);
      await channels.updateShared(base, { openToReaders: false }, at(1));
      await channels.updateShared(base, { status: 'active' }, at(2));
      await channels.restartShared(base, at(3));
      expect(await channelRow(users[0])).toMatchObject({ status: 'paused', pauseReason: 'base_unavailable' });
    });

    it('leaves one alone that its reader is just switching off when it closes', async () => {
      const { base, users } = await sharedWithUsers(1);
      const client = await pool.connect();
      try {
        await client.query('begin');
        await client.query("update notification_channels set status = 'off' where id = $1", [users[0]]);
        const closing = channels.updateShared(base, { openToReaders: false }, at(1));
        await waitUntilBlocked();
        await client.query('commit');
        await expect(closing).resolves.toMatchObject({ paused: [] });
      } finally {
        client.release();
      }
      expect(await channelRow(users[0])).toMatchObject({ status: 'off' });
    });

    it('starts none while it is closed or gone, neither by hand nor after a test, and refuses a new one', async () => {
      const { base, users } = await sharedWithUsers(1);
      const [own] = users;
      const { userId } = await channelRow(own);
      const values = {
        service: 'ntfy',
        name: 'Test',
        events: channelPresetEvents('problems', 'personal'),
        usesShared: true,
        baseChannelId: base,
      } as const;
      await channels.updateShared(base, { openToReaders: false }, at(1));
      for (const gone of [false, true]) {
        if (gone) await channels.deleteShared(base, at(2));
        await expect(channels.updateOwn(userId!, own, { status: 'active' }, at(3))).resolves.toBe('shared_unavailable');
        await expect(channels.restartOwn(userId!, own, at(3))).resolves.toBe(false);
        await expect(channels.create(userId!, values, 20)).resolves.toBe('shared_unavailable');
        expect(await channelRow(own)).toMatchObject({ status: 'paused', pauseReason: 'base_unavailable' });
      }
      // The rest can still be changed.
      await expect(channels.updateOwn(userId!, own, { name: 'Tablet' }, at(4))).resolves.toMatchObject({ name: 'Tablet', status: 'paused' });
    });

    it('also stops one that was just being made when it closes', async () => {
      const base = await channel({ openToReaders: true });
      const userId = await reader();
      const values = {
        service: 'ntfy',
        name: 'Test',
        events: channelPresetEvents('problems', 'personal'),
        usesShared: true,
        baseChannelId: base,
      } as const;
      const client = await pool.connect();
      try {
        // The new row waits for its reader's, after the shared channel was found open.
        await client.query('begin');
        await client.query('select 1 from users where id = $1 for update', [userId]);
        const making = channels.create(userId, values, 20);
        await waitUntilBlocked(1);
        const closing = channels.updateShared(base, { openToReaders: false }, at(1));
        await waitUntilBlocked(2);
        await client.query('commit');
        const made = (await making) as { id: number };
        await expect(closing).resolves.toMatchObject({ paused: [{ id: made.id }] });
        expect(await channelRow(made.id)).toMatchObject({ status: 'paused', pauseReason: 'base_unavailable' });
      } finally {
        client.release();
      }
    });

    it('takes its locks in the order events do, so the two never wait for each other', async () => {
      const { base, users } = await sharedWithUsers(3);
      const { closing, lastIsFree, baseIsFree } = await whileLocked(users[1], async () => {
        const closing = channels.deleteShared(base, at(1));
        await waitUntilBlocked();
        const free = async (id: number) =>
          (await pool.query('select 1 from notification_channels where id = $1 for update skip locked', [id])).rowCount === 1;
        return { closing, lastIsFree: await free(users[2]), baseIsFree: await free(base) };
      });
      await closing;
      expect({ lastIsFree, baseIsFree }).toEqual({ lastIsFree: true, baseIsFree: false });
    });

    it('survives being closed, opened and deleted under a storm of events', { timeout: 60_000 }, async () => {
      for (let round = 0; round < 6; round += 1) {
        const { base, users } = await sharedWithUsers(4);
        const everyone = [...users.reverse(), base];
        const storm = Array.from({ length: 12 }, (_, index) => enqueue(everyone, at(index), { facts: request(index) }));
        await Promise.all([
          ...storm,
          channels.updateShared(base, { openToReaders: false }, at(1)).then(() => channels.updateShared(base, { openToReaders: true }, at(2))),
          ...users.map(async (id) => channels.updateOwn((await channelRow(id)).userId!, id, { name: 'Renamed' }, at(3))),
        ]);
        await Promise.all([enqueue(everyone, at(20)), channels.deleteShared(base, at(21)), enqueue(everyone, at(22))]);
        for (const id of users) expect(await channelRow(id)).toMatchObject({ status: 'paused', baseChannelId: null, usesShared: true });
      }
    });

    it('is only ever changed by its own reader', async () => {
      const [mine, theirs] = [await reader(), await reader()];
      const id = await channel({ userId: theirs });
      await expect(channels.findOne(mine, id)).resolves.toBeUndefined();
      await expect(channels.findOne(null, id)).resolves.toBeUndefined();
      await expect(channels.updateOwn(mine, id, { name: 'Mine' }, at(1))).resolves.toBeUndefined();
      await expect(channels.updateShared(id, { name: 'Mine' }, at(1))).resolves.toBeUndefined();
      await expect(channels.deleteOwn(mine, id)).resolves.toBe(false);
      await expect(channels.deleteShared(id, at(1))).resolves.toBeUndefined();
      expect(await channelRow(id)).toMatchObject({ name: 'Test', userId: theirs });
    });
  });

  describe('sending again', () => {
    it('makes a new message that joins nothing', async () => {
      const id = await channel();
      await enqueue([id], START);
      await send(id, START, REJECTED);
      const [failed] = await rowsOf(id);
      await enqueue([id], at(MINUTE), { facts: request(2) });

      const again = await deliveries.resend(failed.id, id, at(2 * MINUTE));

      expect(again).toMatchObject({ status: 'waiting', groupKey: null, facts: [request(1)], dueAt: at(2 * MINUTE), tries: 0 });
      expect(again?.id).not.toBe(failed.id);
      expect(await rowsOf(id)).toHaveLength(3);
    });

    it('has one that waits for a failing service tried now, without using up a planned try', async () => {
      const id = await channel({ failingSince: START, failedTries: 4, nextAttemptAt: at(HOUR) });
      await enqueue([id], START);
      const [waiting] = await rowsOf(id);

      await expect(deliveries.resend(waiting.id, id, at(MINUTE))).resolves.toMatchObject({ id: waiting.id, dueAt: at(MINUTE) });
      expect(await channelRow(id)).toMatchObject({ failingSince: START, failedTries: 3, nextAttemptAt: null });
      expect((await deliveries.takeChannel('a', LEASE, at(MINUTE)))?.id).toBe(id);
    });

    it('does nothing for a channel that is not active, a message on its way, or one of another channel', async () => {
      const id = await channel();
      const other = await channel();
      await enqueue([id], START);
      const { delivery } = await start(id, START);

      await expect(deliveries.resend(delivery.id, id, START)).resolves.toBeNull();
      await expect(deliveries.resend(delivery.id, other, START)).resolves.toBeNull();
      await expect(deliveries.resend(randomUUID(), id, START)).resolves.toBeNull();
      await channels.updateShared(id, { status: 'off' }, at(1));
      await expect(deliveries.resend(delivery.id, id, START)).resolves.toBeNull();
    });
  });

  describe('the log', () => {
    it('pages and counts by filter, newest first', async () => {
      const id = await channel();
      const other = await channel();
      const statuses = ['delivered', 'failed', 'dropped', 'waiting', 'sending', 'delivered'] as const;
      await db.insert(notificationDeliveries).values(
        statuses.map((status, index) => ({
          channelId: id,
          event: NotificationType.ScanFailed,
          facts: [{}],
          status,
          dueAt: at(index),
          createdAt: at(index),
          finishedAt: status === 'waiting' || status === 'sending' ? null : at(index),
        })),
      );
      await enqueue([other], START);

      const page = await deliveries.findPage({ channelIds: [id], show: 'all' }, 4);
      expect(page).toMatchObject({ hasMore: true, counts: { all: 6, problems: 2, waiting: 2 } });
      expect(page.rows.map((row) => row.status)).toEqual(['delivered', 'sending', 'waiting', 'dropped']);
      const rest = await deliveries.findPage({ channelIds: [id], show: 'all' }, 4, page.rows[3]);
      expect(rest).toMatchObject({ hasMore: false, counts: { all: 6, problems: 2, waiting: 2 } });
      expect(rest.rows.map((row) => row.status)).toEqual(['failed', 'delivered']);
      const problems = await deliveries.findPage({ channelIds: [id], show: 'problems' }, 2);
      expect(problems.rows.map((row) => row.status)).toEqual(['dropped', 'failed']);
      expect(problems.hasMore).toBe(false);
      expect((await deliveries.findPage({ channelIds: [id, other], show: 'waiting' }, 10)).rows).toHaveLength(3);
      expect((await deliveries.findLatest([id, other])).get(id)).toMatchObject({ createdAt: at(5) });
      expect(await deliveries.countOpen([id, other])).toEqual(
        new Map([
          [id, { waiting: 2, undelivered: 1 }],
          [other, { waiting: 1, undelivered: 0 }],
        ]),
      );
    });

    it('goes on behind the last message, also among those of one moment and when more arrive above', async () => {
      const ids = await Promise.all([channel(), channel(), channel()]);
      await enqueue(ids, at(1));
      await enqueue(ids, at(2), { event: NotificationType.ScanFailed, facts: {} });
      const asked = { channelIds: ids, show: 'all' } as const;
      const all = (await deliveries.findPage(asked, 10)).rows.map((row) => row.id);
      expect(all).toHaveLength(6);

      const first = await deliveries.findPage(asked, 2);
      await enqueue(ids, at(3), { event: NotificationType.MigrationFailed, facts: {} });
      const second = await deliveries.findPage(asked, 2, first.rows[1]);
      const third = await deliveries.findPage(asked, 2, second.rows[1]);
      expect([...first.rows, ...second.rows, ...third.rows].map((row) => row.id)).toEqual(all);
      expect([first.hasMore, second.hasMore, third.hasMore]).toEqual([true, true, false]);
    });

    it('finds what a failing channel was answered, not what waits behind it', async () => {
      const failing = await channel();
      const fine = await channel();
      await enqueue([failing, fine], START);
      await send(failing, START, RETRY);
      await enqueue([failing], at(1), { event: NotificationType.ScanFailed, facts: {} });

      expect(await deliveries.findFailures([failing, fine])).toEqual(new Map([[failing, { responseStatus: 503, errorCode: 'server_error' }]]));
      expect(await deliveries.findFailures([])).toEqual(new Map());
    });

    it('deletes finished messages in batches, and never one that waits', async () => {
      const id = await channel({ service: 'webhook' });
      await db.insert(notificationDeliveries).values([
        ...Array.from({ length: 25 }, (_, index) => ({
          channelId: id,
          event: NotificationType.ScanFailed,
          facts: [{}],
          status: 'delivered' as const,
          dueAt: at(index),
          createdAt: at(index),
          finishedAt: at(index),
        })),
        { channelId: id, event: NotificationType.ScanFailed, facts: [{}], dueAt: at(-HOUR), createdAt: at(-HOUR) },
        { channelId: id, event: NotificationType.ScanFailed, facts: [{}], status: 'failed', dueAt: START, createdAt: START, finishedAt: at(HOUR) },
      ]);

      await expect(deliveries.deleteFinishedBefore(at(MINUTE), 10)).resolves.toBe(25);
      expect((await rowsOf(id)).map((row) => row.status)).toEqual(['waiting', 'failed']);
    });
  });

  describe('deleting', () => {
    it('leaves nothing behind when a channel goes', async () => {
      const id = await channel();
      await enqueue([id], START);
      const started = await start(id, START);
      await expect(channels.deleteShared(id, START)).resolves.toEqual({ paused: [] });

      expect(await db.select().from(notificationDeliveries)).toEqual([]);
      await expect(deliveries.finish(started, 'worker', DELIVERED, START)).resolves.toBe('lost');
    });

    it('leaves nothing behind when a reader goes, and pauses nobody by accident', async () => {
      const userId = await reader();
      const base = await channel({ openToReaders: true });
      const personal = await channel({ userId, baseChannelId: base, usesShared: true });
      await enqueue([personal], START);
      await db.insert(schema.notificationChannelCodes).values({ userId, channelId: personal, kind: 'email', codeHash: 'x', expiresAt: START });

      // The shared channel goes first: the reader's stays, and still knows it had no address of its own.
      await channels.deleteShared(base, START);
      expect(await channelRow(personal)).toMatchObject({ baseChannelId: null, usesShared: true });

      await db.delete(schema.users).where(eq(schema.users.id, userId));
      expect(await db.select().from(notificationChannels)).toEqual([]);
      expect(await db.select().from(notificationDeliveries)).toEqual([]);
      expect(await db.select().from(schema.notificationChannelCodes)).toEqual([]);
    });

    it('refuses rows that make no sense', async () => {
      await expect(channel({ service: 'web_push' })).rejects.toThrow();
      await expect(channel({ usesShared: true })).rejects.toThrow();
    });
  });

  describe('the worker', () => {
    interface Send {
      channelId: number;
      messageId: string;
      facts: ChannelFacts[];
      recipient: string | null;
      hasPicture: boolean;
      at: Date;
    }
    type Answer = (send: Send) => SendResult | Promise<SendResult>;

    const OK: SendResult = { kind: 'delivered', status: 200 };
    const DOWN: SendResult = { kind: 'retry', code: 'unreachable' };

    let now: Date;
    let sent: Send[];
    let notices: NotifyPayload[];
    let answer: Answer;
    let signals: ChannelSignals;
    let worker: ChannelWorker;
    let compose: ChannelOutgoing['compose'];
    let wantsPicture: boolean;
    let clock: () => Date;
    let limits: Map<ChannelService, number>;

    beforeEach(() => {
      now = START;
      clock = () => now;
      limits = new Map();
      sent = [];
      notices = [];
      answer = () => OK;
      signals = new ChannelSignals();
      wantsPicture = false;
      compose = (content, { withPicture }) =>
        Promise.resolve({
          ...content,
          facts: [...content.facts],
          message: {} as never,
          locale: 'en',
          link: null,
          picture: withPicture ? ({} as never) : null,
        });
      const adapter: Pick<ChannelAdapter, 'service' | 'sharing' | 'recipients' | 'wantsPicture' | 'send'> = {
        service: 'ntfy',
        recipients: ({ addresses }) => (addresses ?? []) as string[],
        sharing: { join: (shared, own) => ({ config: { ...shared.config, ...own.config }, secrets: {} }) } as ChannelAdapter['sharing'],
        wantsPicture: () => wantsPicture,
        send: async ({ config }, { id: messageId, facts, recipient, picture }) => {
          const send = { channelId: Number(config.id), messageId, facts, recipient, hasPicture: picture !== null, at: clock() };
          sent.push(send);
          return answer(send);
        },
      };
      const destinations = new ChannelDestinations(
        { find: () => adapter } as never,
        { open: (sealed: string | null) => Promise.resolve(sealed === 'lost' ? { unreadable: 'wrong_key' } : { values: {} }) } as never,
        channels,
      );
      worker = new ChannelWorker(
        channels,
        deliveries,
        { placesByService: () => limits } as unknown as ChannelAdapterRegistry,
        destinations,
        { compose: (...args: Parameters<typeof compose>) => compose(...args) } as never,
        readers,
        new ChannelPauseNotifier({ notify: (payload: NotifyPayload) => Promise.resolve(void notices.push(payload)) } as never),
        signals,
        () => clock(),
      );
      for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
    });

    afterEach(async () => {
      await worker.onApplicationShutdown();
      vi.restoreAllMocks();
    });

    /** A channel whose settings name it, so that the service can tell who sends. */
    async function sender(values: Partial<NewNotificationChannelRow> = {}): Promise<number> {
      const id = await channel(values);
      await db.update(notificationChannels).set({ config: { id } }).where(eq(notificationChannels.id, id));
      return id;
    }

    /** Woken as the dispatcher does it: this suite adds messages behind its back. */
    async function run(time: Date = now): Promise<void> {
      now = time;
      signals.queued();
      await worker.idle();
    }

    /** As the clock goes on, a tick every 15 seconds would find what is due. This jumps from one to the next. */
    async function runUntil(end: Date): Promise<void> {
      for (;;) {
        await run();
        const rows = await db.select().from(notificationChannels);
        const waiting = await db.select().from(notificationDeliveries).where(eq(notificationDeliveries.status, 'waiting'));
        const next = waiting
          .map((row) => Math.max(row.dueAt.getTime(), rows.find(({ id }) => id === row.channelId)?.nextAttemptAt?.getTime() ?? 0))
          .sort((a, b) => a - b)[0];
        if (next === undefined || next > end.getTime()) break;
        now = new Date(Math.max(next, now.getTime()));
      }
      now = end;
    }

    const minutes = () => sent.map((send) => (send.at.getTime() - START.getTime()) / MINUTE);

    it('sends what waits as soon as it is woken, and has nothing to do afterwards', async () => {
      const id = await sender();
      await enqueue([id], START);
      await run();

      expect(sent).toHaveLength(1);
      expect(await rowsOf(id)).toEqual([expect.objectContaining({ status: 'delivered', tries: 1, responseStatus: 200, finishedAt: START })]);
      expect(await channelRow(id)).toMatchObject({ lastSuccessAt: START, leaseOwner: null, failedTries: 0 });
      await run(at(MINUTE));
      expect(sent).toHaveLength(1);
    });

    it('tries a single message at every step of a day, then pauses the channel and says so once', async () => {
      const id = await sender({ name: 'Family' });
      answer = () => DOWN;
      await enqueue([id], START);
      await runUntil(at(3 * 24 * HOUR));

      expect(minutes()).toEqual([0, 0.5, 3, 15, 45, 120, 300, 660, 1080, 1440]);
      expect(new Set(sent.map(({ messageId }) => messageId)).size).toBe(1);
      expect(await rowsOf(id)).toEqual([expect.objectContaining({ status: 'failed', tries: 10, errorCode: 'unreachable' })]);
      expect(await channelRow(id)).toMatchObject({ status: 'paused', pauseReason: 'unreachable', pausedAt: at(24 * HOUR) });
      expect(notices).toEqual([
        expect.objectContaining({
          type: NotificationType.NotificationChannelPaused,
          scope: { kind: 'permission', permission: Permission.ManageAppSettings },
          actionUrl: '/settings/admin/notification-channels',
          meta: { channelId: id, channelName: 'Family', service: 'ntfy', shared: true, code: 'unreachable' },
        }),
      ]);
    });

    it('collects a day without a connection into few messages', async () => {
      const id = await sender();
      answer = () => DOWN;
      for (let index = 1; index <= 20; index += 1) {
        await enqueue([id], now, { facts: request(index) });
        await runUntil(at(index * 20 * MINUTE));
      }
      answer = () => OK;
      sent = [];
      await runUntil(at(12 * HOUR));

      const counts = (await rowsOf(id)).map((row) => row.count);
      expect(counts.reduce((sum, count) => sum + count, 0)).toBe(20);
      expect(sent.length).toBeLessThanOrEqual(2);
    });

    it('does not hold Monday against a channel that fails again on Friday', async () => {
      const id = await sender();
      answer = () => DOWN;
      await enqueue([id], START);
      await runUntil(at(20 * HOUR));
      expect(await channelRow(id)).toMatchObject({ status: 'active', failedTries: 9, failingSince: START });

      answer = () => OK;
      await runUntil(at(25 * HOUR));
      expect(await channelRow(id)).toMatchObject({ status: 'active', failedTries: 0, failingSince: null, nextAttemptAt: null });

      const friday = at(4 * 24 * HOUR);
      now = friday;
      answer = () => DOWN;
      await enqueue([id], friday);
      await runUntil(new Date(friday.getTime() + 20 * HOUR));
      expect(await channelRow(id)).toMatchObject({ status: 'active', failingSince: friday });
      expect(notices).toEqual([]);
    });

    it('finds what was held back without being woken, but does not ask again and again when there is nothing', async () => {
      const id = await sender();
      await run();
      const look = vi.spyOn(deliveries, 'takeChannel');
      for (let i = 0; i < 5; i += 1) await worker.tick();
      expect(look).not.toHaveBeenCalled();

      await enqueue([id], START);
      await enqueue([id], START, { event: NotificationType.ScanFailed, facts: { library: { id: 3, name: 'Fiction' } } });
      answer = () => ({ kind: 'wait', code: 'rate_limited', afterMs: 2 * MINUTE });
      await run();
      expect(sent).toHaveLength(1);

      answer = () => OK;
      now = at(2 * MINUTE);
      await worker.tick();
      await worker.idle();
      expect(sent).toHaveLength(3);
    });

    it('waits as long as it is asked to', async () => {
      const id = await sender();
      answer = () => (sent.length === 1 ? { kind: 'wait', code: 'rate_limited', status: 429, afterMs: 7 * MINUTE } : OK);
      await enqueue([id], START);
      await run();
      expect(await channelRow(id)).toMatchObject({ failedTries: 0, failingSince: null, nextAttemptAt: at(7 * MINUTE) });
      await runUntil(at(HOUR));

      expect(minutes()).toEqual([0, 7]);
      expect((await rowsOf(id))[0]).toMatchObject({ status: 'delivered', tries: 2 });
    });

    it('pauses at once when the service says that it is over, and fails what waits', async () => {
      const id = await sender({ service: 'webhook' });
      answer = () => ({ kind: 'pause', code: 'gone', status: 410 });
      for (let index = 1; index <= 3; index += 1) await enqueue([id], at(index), { facts: request(index), grouped: false });
      await run(at(10));

      expect(sent).toHaveLength(1);
      expect((await rowsOf(id)).map((row) => [row.status, row.errorCode])).toEqual(Array(3).fill(['failed', 'gone']));
      expect(notices).toHaveLength(1);
    });

    it('pauses a channel when five messages in a row are refused, and not when one in between is taken', async () => {
      const id = await sender({ service: 'webhook' });
      answer = ({ facts }) => (facts[0].request?.id === 4 ? OK : { kind: 'rejected', code: 'bad_request', status: 400 });
      for (let index = 1; index <= 9; index += 1) await enqueue([id], at(index), { facts: request(index), grouped: false });
      await run(at(10));

      expect(sent).toHaveLength(9);
      expect(await channelRow(id)).toMatchObject({ status: 'paused', pauseReason: 'bad_request' });
      expect((await rowsOf(id)).map((row) => row.status)).toEqual(['failed', 'failed', 'failed', 'delivered', ...Array(5).fill('failed')]);
      expect(notices).toHaveLength(1);
    });

    it('goes on for as long as only a part of each message fails', async () => {
      const id = await sender({ service: 'apprise' });
      const partly: SendResult = { kind: 'rejected', code: 'partly_failed', status: 424, uncounted: true };
      answer = () => partly;
      for (let index = 1; index <= 7; index += 1) await enqueue([id], at(index), { facts: request(index), grouped: false });
      await run(at(10));

      expect(sent).toHaveLength(7);
      expect(await channelRow(id)).toMatchObject({ status: 'active', rejectedInARow: 0 });
      expect((await rowsOf(id)).every(({ status, errorCode }) => status === 'failed' && errorCode === 'partly_failed')).toBe(true);
    });

    describe('with several addresses', () => {
      const GOOD = 'good@example.com';
      const DEAD = ['a', 'b', 'c', 'd', 'e', 'f'].map((name) => `${name}@example.com`);
      const REFUSED: SendResult = { kind: 'rejected', code: 'recipient_refused', status: 550 };
      const deadOnes: Answer = ({ recipient }) => (recipient === GOOD ? OK : REFUSED);

      async function mailing(addresses: string[]): Promise<number> {
        const id = await channel({ service: 'email' });
        await db.update(notificationChannels).set({ config: { id, addresses } }).where(eq(notificationChannels.id, id));
        return id;
      }

      /** One message with a row for each address, which go out in the order of the list. */
      async function happens(id: number, addresses: string[], time: Date): Promise<void> {
        const event = NotificationType.BookRequestSubmitted;
        const facts = request(1);
        const targets = addresses.map((recipient) => ({ channelId: id, facts, groupKey: channelGroupKey(event, facts), recipient }));
        await deliveries.enqueue({ event, windowMs: groupWindowMs(event), targets }, time);
        for (const [index, recipient] of addresses.entries()) {
          await db
            .update(notificationDeliveries)
            .set({
              id: `00000000-0000-4000-8000-${String(time.getTime() * 10 + index)
                .padStart(12, '0')
                .slice(-12)}`,
            })
            .where(
              and(
                eq(notificationDeliveries.channelId, id),
                eq(notificationDeliveries.recipient, recipient),
                eq(notificationDeliveries.createdAt, time),
              ),
            );
        }
        await run(time);
      }

      it('counts a message once, however many addresses refuse it, and tries all of them', async () => {
        const id = await mailing(DEAD);
        answer = deadOnes;
        await happens(id, DEAD, START);

        expect(sent.map(({ recipient }) => recipient)).toEqual(DEAD);
        expect((await rowsOf(id)).map(({ status, tries }) => [status, tries])).toEqual(DEAD.map(() => ['failed', 1]));
        expect(await channelRow(id)).toMatchObject({ status: 'active', rejectedInARow: 1 });
        expect(notices).toEqual([]);
      });

      it('pauses once five different messages were refused everywhere, and says so', async () => {
        const id = await mailing(DEAD);
        // That it worked once does not excuse what comes after it.
        await happens(id, DEAD, START);
        answer = deadOnes;
        for (let index = 1; index <= 4; index += 1) await happens(id, DEAD, at(index * HOUR));
        expect(await channelRow(id)).toMatchObject({ status: 'active', rejectedInARow: 4 });
        await happens(id, DEAD, at(5 * HOUR));

        expect(sent).toHaveLength(36);
        expect(await channelRow(id)).toMatchObject({ status: 'paused', pauseReason: 'recipient_refused' });
        expect(notices).toHaveLength(1);
      });

      it.each([
        ['first', [GOOD, ...DEAD]],
        ['last', [...DEAD, GOOD]],
      ])('goes on for one good address among dead ones, when it comes %s', async (_, addresses) => {
        const id = await mailing(addresses);
        answer = deadOnes;
        for (let index = 0; index < 7; index += 1) {
          await happens(id, addresses, at(index * HOUR));
          expect(await channelRow(id)).toMatchObject({ status: 'active', rejectedInARow: 0 });
        }
        expect(sent.map(({ recipient }) => recipient)).toEqual(Array(7).fill(addresses).flat());
      });

      it('waits for an address that asks for time before it calls anything refused', async () => {
        const addresses = [GOOD, ...DEAD];
        const id = await mailing(addresses);
        answer = (send) =>
          send.recipient === GOOD && send.at < at(3 * HOUR) ? { kind: 'later', code: 'recipient_refused', status: 451 } : deadOnes(send);
        // What comes meanwhile joins the message that waits for the good one, and is a new one for the others.
        for (let index = 0; index < 8; index += 1) await happens(id, addresses, at(index * 11 * MINUTE));
        expect(await channelRow(id)).toMatchObject({ status: 'active', rejectedInARow: 0 });

        await runUntil(at(6 * HOUR));
        const [delivered] = (await rowsOf(id)).filter(({ status }) => status === 'delivered');
        expect(delivered).toMatchObject({ recipient: GOOD, count: 8 });
        expect(await channelRow(id)).toMatchObject({ status: 'active' });
      });

      it('does not pause for one address that somebody tries again and again', async () => {
        const id = await mailing([GOOD, 'a@example.com']);
        answer = deadOnes;
        await happens(id, [GOOD, 'a@example.com'], START);
        const dead = (await rowsOf(id)).find(({ status }) => status === 'failed')!;
        for (let index = 1; index <= 6; index += 1) {
          expect(await deliveries.resend(dead.id, id, at(index * MINUTE))).not.toBeNull();
          await run(at(index * MINUTE));
        }
        expect(sent).toHaveLength(8);
        expect(await channelRow(id)).toMatchObject({ status: 'active', rejectedInARow: 0 });
      });
    });

    describe('with pictures', () => {
      beforeEach(() => void (wantsPicture = true));

      it('sends a message without its picture once it failed twice with it, and the next one with its own', async () => {
        const id = await sender();
        answer = ({ hasPicture }) => (hasPicture ? { kind: 'retry', code: 'server_error', status: 500 } : OK);
        for (let index = 1; index <= 2; index += 1) await enqueue([id], at(index), { facts: request(index), grouped: false });
        await runUntil(at(HOUR));

        expect(sent.map(({ facts, hasPicture }) => [facts[0].request?.id, hasPicture])).toEqual([
          [1, true],
          [1, true],
          [1, false],
          [2, true],
          [2, true],
          [2, false],
        ]);
        expect((await rowsOf(id)).map(({ status }) => status)).toEqual(['delivered', 'delivered']);
      });

      it('keeps the picture of a message that was only asked to wait', async () => {
        const id = await sender();
        answer = () => (sent.length < 4 ? { kind: 'wait', code: 'rate_limited', status: 429, afterMs: 5_000 } : OK);
        await enqueue([id], START);
        await runUntil(at(HOUR));
        expect(sent.map(({ hasPicture }) => hasPicture)).toEqual([true, true, true, true]);
      });
    });

    it('runs again after a test went through', async () => {
      const id = await sender({ status: 'paused', pauseReason: 'unreachable', pausedAt: START });
      await enqueue([id], START);
      await run();
      expect(sent).toEqual([]);

      await expect(channels.restartShared(id, now)).resolves.toBe(true);
      await enqueue([id], now);
      await run();
      expect(sent).toHaveLength(1);
    });

    it('does not make a healthy channel wait for more dead ones than there are places', async () => {
      const dead = await Promise.all(Array.from({ length: CHANNEL_PLACES + 4 }, () => sender({ failingSince: at(-HOUR) })));
      const healthy = await sender();
      answer = async ({ channelId }) => {
        if (channelId === healthy) return OK;
        await new Promise((resolve) => setTimeout(resolve, 100));
        return DOWN;
      };
      for (const [index, id] of [...dead, healthy].entries()) await enqueue([id], at(index));
      await run(at(100));
      expect(sent[0].channelId).toBe(healthy);
      expect(sent).toHaveLength(dead.length + 1);

      // From now on they back off, and hold nobody up.
      await enqueue([healthy], at(11 * MINUTE), { facts: request(2) });
      await runUntil(at(11 * MINUTE));
      expect((await rowsOf(healthy)).every((row) => row.status === 'delivered')).toBe(true);
    });

    it('sends in order, and gives others a turn after twenty messages', async () => {
      const busy = await Promise.all(Array.from({ length: CHANNEL_PLACES }, () => sender({ service: 'webhook' })));
      const small = await sender({ service: 'webhook' });
      for (let index = 1; index <= 45; index += 1) await enqueue(busy, at(index), { facts: request(index), grouped: false });
      await enqueue([small], at(100), { grouped: false });
      await run(at(200));

      expect(sent).toHaveLength(busy.length * 45 + 1);
      for (const id of busy) {
        expect(sent.filter(({ channelId }) => channelId === id).map(({ facts }) => facts[0].request?.id)).toEqual(
          Array.from({ length: 45 }, (_, index) => index + 1),
        );
      }
      const before = sent.slice(
        0,
        sent.findIndex(({ channelId }) => channelId === small),
      );
      for (const id of busy) expect(before.filter(({ channelId }) => channelId === id).length).toBeLessThanOrEqual(40);
    }, 20_000);

    it('keeps to the number a service has for itself', async () => {
      const ids = await Promise.all([1, 2, 3, 4].map(() => sender()));
      limits.set('ntfy', 2);
      let [open, most] = [0, 0];
      answer = async () => {
        most = Math.max(most, (open += 1));
        await new Promise((resolve) => setTimeout(resolve, 50));
        open -= 1;
        return OK;
      };
      await enqueue(ids, START);
      await run();
      expect({ sent: sent.length, most }).toEqual({ sent: 4, most: 2 });
    });

    describe('with a service that hangs', () => {
      const SECOND = 1_000;
      /** The clock and every wait run this much faster than the day. */
      const SPEED = 50;
      const TICK = 15 * SECOND;
      const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms / SPEED));
      const timesOut: SendResult = { kind: 'retry', code: 'timed_out' };

      async function onOneService(readers: number): Promise<number[]> {
        const base = await sender({ openToReaders: true, status: 'off' });
        const userIds = await Promise.all(Array.from({ length: readers }, () => reader()));
        const events = channelPresetEvents('everything', 'personal');
        const rows = await db
          .insert(notificationChannels)
          .values(userIds.map((userId) => ({ service: 'ntfy' as const, name: 'Test', userId, baseChannelId: base, usesShared: true, events })))
          .returning({ id: notificationChannels.id });
        return rows.map(({ id }) => id);
      }
      async function ofOneReader(count: number): Promise<number[]> {
        const userId = await reader();
        return Promise.all(Array.from({ length: count }, () => sender({ userId, events: channelPresetEvents('everything', 'personal') })));
      }

      it.each<[string, () => Promise<number[]>, () => Promise<SendResult>]>([
        ['twenty readers on a service that never answers', () => onOneService(20), () => wait(10 * SECOND).then(() => timesOut)],
        ['two hundred readers on a service that never answers', () => onOneService(200), () => wait(10 * SECOND).then(() => timesOut)],
        ['twenty channels of one reader, whose service takes nine seconds', () => ofOneReader(20), () => wait(9 * SECOND).then(() => OK)],
      ])(
        'sends for the others within half a minute beside %s',
        async (_, make, hang) => {
          const slow = await make();
          const healthy = await sender({ service: 'webhook' });
          answer = ({ channelId }) => (channelId === healthy ? OK : hang());
          const startedAt = performance.now();
          clock = () => at((performance.now() - startedAt) * SPEED);
          const ticks = setInterval(() => void worker.tick(), TICK / SPEED);

          const askedAt: number[] = [];
          for (let round = 1; round <= 6; round += 1) {
            askedAt.push(clock().getTime());
            await enqueue([...slow, healthy], clock(), { facts: request(round), grouped: false });
            signals.queued();
            await wait(50 * SECOND);
          }
          // They are not forgotten either.
          const others = () => sent.filter(({ channelId }) => channelId !== healthy).length;
          await vi.waitFor(() => expect(others()).toBeGreaterThan(20), { timeout: 30_000 });
          clearInterval(ticks);

          const reached = sent.filter(({ channelId }) => channelId === healthy);
          const waited = reached.map((send, round) => (send.at.getTime() - askedAt[round]) / SECOND);
          expect(waited).toHaveLength(6);
          expect(Math.max(...waited)).toBeLessThan(30);
        },
        60_000,
      );
    });

    it('gives up a message it cannot make, and sends the next one', async () => {
      const id = await sender({ service: 'webhook' });
      const working = compose;
      compose = (content, style) => (content.facts[0].request?.id === 1 ? Promise.reject(new Error('no words')) : working(content, style));
      await enqueue([id], at(1), { facts: request(1), grouped: false });
      await enqueue([id], at(2), { facts: request(2), grouped: false });
      await run(at(3));

      expect((await rowsOf(id)).map((row) => row.status)).toEqual(['failed', 'delivered']);
      expect(await channelRow(id)).toMatchObject({ status: 'active' });
    });

    it('pauses a channel whose secrets were lost, instead of failing for a day', async () => {
      const id = await sender({ secretsEnc: 'lost' });
      await enqueue([id], START);
      await run();
      expect(sent).toEqual([]);
      expect(await channelRow(id)).toMatchObject({ status: 'paused', pauseReason: 'secret_unreadable' });
    });

    it('sends a message again when the answer could not be stored, once the lease has lapsed', async () => {
      const id = await sender();
      await enqueue([id], START);
      const finish = vi.spyOn(deliveries, 'finish').mockRejectedValueOnce(new Error('database away'));
      await run();
      expect((await rowsOf(id))[0].status).toBe('sending');

      await run(at(30_000));
      expect(sent).toHaveLength(1);
      await run(at(MINUTE + 1));
      expect(sent.map(({ messageId }) => messageId)).toEqual([sent[0].messageId, sent[0].messageId]);
      expect((await rowsOf(id))[0]).toMatchObject({ status: 'delivered' });
      finish.mockRestore();
    });

    it('copes with a channel that is deleted or changed while its message is on its way', async () => {
      const gone = await sender();
      answer = async () => {
        await channels.deleteShared(gone, now);
        return DOWN;
      };
      await enqueue([gone], START);
      await run();
      expect(await db.select().from(notificationDeliveries)).toEqual([]);

      const changed = await sender();
      answer = async ({ channelId }) => {
        if (sent.length > 2) return OK;
        await channels.updateShared(channelId, { name: 'New address' }, now);
        return DOWN;
      };
      await enqueue([changed], START);
      await run();
      // The failure belonged to the old settings, so the new ones are tried at once.
      expect((await rowsOf(changed))[0]).toMatchObject({ status: 'delivered' });
      expect(await channelRow(changed)).toMatchObject({ failingSince: null, failedTries: 0 });
      expect(notices).toEqual([]);
    });

    describe('for a reader', () => {
      const own = async (userId: number, values: Partial<NewNotificationChannelRow> = {}) =>
        sender({ userId, events: channelPresetEvents('everything', 'personal'), ...values });

      it('words the message in the language they have when it goes out', async () => {
        const userId = await reader([], { locale: 'de' });
        const styles: unknown[] = [];
        const plain = compose;
        compose = (content, style) => {
          styles.push(style.locale);
          return plain(content, style);
        };
        const id = await own(userId);
        await enqueue([id], START);
        await run();
        await db
          .update(schema.userPreferences)
          .set({ data: { locale: 'fr' } })
          .where(eq(schema.userPreferences.userId, userId));
        await enqueue([id], at(HOUR));
        await run(at(HOUR));
        expect(styles).toEqual(['de', 'fr']);
      });

      it.each<[string, (userId: number) => Promise<unknown>]>([
        ['is switched off', (userId) => db.update(schema.users).set({ active: false }).where(eq(schema.users.id, userId))],
        [
          'loses the permission it was for',
          (userId) =>
            db
              .delete(schema.userPermissions)
              .where(and(eq(schema.userPermissions.userId, userId), eq(schema.userPermissions.permissionName, Permission.ManageBookRequests))),
        ],
        [
          'loses the notifications',
          (userId) =>
            db
              .delete(schema.userPermissions)
              .where(and(eq(schema.userPermissions.userId, userId), eq(schema.userPermissions.permissionName, Permission.NotificationAccess))),
        ],
      ])('sends nothing that waited when the reader %s, and holds it against nobody', async (_, change) => {
        const userId = await reader([Permission.ManageBookRequests]);
        const id = await own(userId);
        await enqueue([id], START, { audience: { permission: Permission.ManageBookRequests } });
        await change(userId);
        await run();

        expect(sent).toEqual([]);
        expect(notices).toEqual([]);
        expect(await rowsOf(id)).toEqual([expect.objectContaining({ status: 'dropped', errorCode: 'switched_off', finishedAt: START })]);
        expect(await channelRow(id)).toMatchObject({ status: 'active', failingSince: null, failedTries: 0, lastSuccessAt: null });
      });

      it('sends nothing about a library, or a book, that was closed to the reader meanwhile', async () => {
        const { libraryId, bookIds } = await library(2);
        const userId = await reader([Permission.ManageLibraries, Permission.LibraryGenerateStoryGuide], { libraries: [libraryId] });
        const id = await own(userId);
        const scan = { event: NotificationType.ScanFailed, facts: { library: { id: libraryId, name: 'Fiction' } }, audience: { libraryId } };
        const guide = { event: NotificationType.StoryGuideReady, facts: { book: { id: bookIds[0], title: 'Dune' }, path: `/book/${bookIds[0]}` } };
        await enqueue([id], START, scan);
        await enqueue([id], at(1), guide);
        await run(at(2));
        expect(sent).toHaveLength(2);

        await enqueue([id], at(4 * HOUR), scan);
        await enqueue([id], at(4 * HOUR), guide);
        await db.delete(schema.userLibraryAccess).where(eq(schema.userLibraryAccess.userId, userId));
        await run(at(4 * HOUR));
        expect(sent).toHaveLength(2);
        expect((await rowsOf(id)).map((row) => row.status)).toEqual(['delivered', 'delivered', 'dropped', 'dropped']);
      });

      it('does not name a library that was closed to the reader meanwhile, in a message only for them', async () => {
        const { libraryId } = await library(0);
        const userId = await reader([Permission.LibraryEditMetadata], { libraries: [libraryId] });
        const id = await own(userId);
        const facts = { moved: true, library: { id: libraryId, name: 'Fiction' }, succeeded: 3, failed: 0, path: `/library/${libraryId}` };
        await enqueue([id], START, { event: NotificationType.BulkRenameCompleted, facts });
        await run();
        await enqueue([id], at(HOUR), { event: NotificationType.BulkRenameCompleted, facts });
        await db.delete(schema.userLibraryAccess).where(eq(schema.userLibraryAccess.userId, userId));
        await run(at(HOUR));
        expect(sent.map((send) => send.facts)).toEqual([[facts], [{ moved: true, succeeded: 3, failed: 0, path: '/' }]]);
      });

      it('goes through the shared channel, and keeps nothing that was learned about it', async () => {
        const base = await sender({ openToReaders: true, status: 'off' });
        const id = await channel({ userId: await reader(), baseChannelId: base, usesShared: true, config: { topic: 'maya' } });
        answer = () => ({ kind: 'delivered', status: 200, config: { id: base, topic: 'maya', server: 'http://10.0.0.5' } });
        await enqueue([id], START);
        await run();
        // The address is the shared one's, also when that one itself is off.
        expect(sent).toEqual([expect.objectContaining({ channelId: base })]);
        const { config, lastSuccessAt } = await channelRow(id);
        expect({ config, lastSuccessAt }).toEqual({ config: { topic: 'maya' }, lastSuccessAt: START });
      });

      it('pauses when the shared channel is not there, and tells its reader', async () => {
        const userId = await reader();
        const id = await channel({ userId, name: 'Tablet', usesShared: true, baseChannelId: null });
        await enqueue([id], START);
        await run();
        expect(sent).toEqual([]);
        expect(await channelRow(id)).toMatchObject({ status: 'paused', pauseReason: 'base_unavailable' });
        expect(notices).toEqual([
          expect.objectContaining({
            scope: { kind: 'user', userId },
            actionUrl: '/settings/notifications?tab=channels',
            meta: { channelId: id, channelName: 'Tablet', service: 'ntfy', shared: false, code: 'base_unavailable' },
          }),
        ]);
      });
    });

    it('finishes what it is sending at shutdown, and takes nothing new', async () => {
      const id = await sender({ service: 'webhook' });
      let release: () => void = () => undefined;
      answer = () => new Promise((resolve) => (release = () => resolve(OK)));
      await enqueue([id], at(1), { grouped: false });
      await enqueue([id], at(2), { grouped: false });
      now = at(3);
      await worker.tick();
      await vi.waitFor(() => expect(sent).toHaveLength(1));

      const stopped = worker.onApplicationShutdown();
      release();
      await stopped;
      expect((await rowsOf(id)).map((row) => row.status)).toEqual(['delivered', 'waiting']);
      expect(await channelRow(id)).toMatchObject({ leaseOwner: null });

      signals.queued();
      await run(at(HOUR));
      expect(sent).toHaveLength(1);
    });
  });

  /** Does something while somebody else holds the row of a channel. A promise in the result is not waited for. */
  async function whileLocked<T>(channelId: number, work: () => Promise<T>): Promise<T> {
    const client = await pool.connect();
    try {
      await client.query('begin');
      await client.query('select 1 from notification_channels where id = $1 for update', [channelId]);
      return await work();
    } finally {
      await client.query('rollback');
      client.release();
    }
  }

  /** Gives up by itself, so that a test which fails leaves no transaction open behind it. */
  const orBlocked = <T>(work: Promise<T>, ms: number): Promise<T | 'blocked'> =>
    Promise.race([work, new Promise<'blocked'>((resolve) => setTimeout(resolve, ms, 'blocked'))]);

  /** Until some other sessions wait for a lock. */
  async function waitUntilBlocked(sessions = 1): Promise<void> {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const { rows } = await pool.query<{ waiting: number }>(
        `select count(*)::int as waiting from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
      );
      if (rows[0].waiting >= sessions) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error('Nothing waits for the lock');
  }
});
