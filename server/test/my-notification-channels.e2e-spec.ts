import { randomUUID } from 'crypto';
import { and, eq, inArray } from 'drizzle-orm';
import {
  NotificationLevel,
  NotificationType,
  Permission,
  channelPresetEvents,
  type ChannelTestResult,
  type CreatePersonalChannelRequest,
  type Locale,
  type PersonalChannel,
  type PersonalChannelList,
  type SharedChannel,
} from '@bookorbit/types';

import * as schema from '../src/db/schema';
import { ChannelDispatcher } from '../src/modules/notification/channels/channel-dispatcher.service';
import { ChannelOutgoing } from '../src/modules/notification/channels/channel-outgoing.service';
import { ChannelTestLimiter } from '../src/modules/notification/channels/channel-test-limiter';
import { ChannelWorker } from '../src/modules/notification/channels/channel-worker.service';
import { respond, startReceiver, type Receiver } from '../src/modules/notification/channels/testing/receiver';
import { NotificationService } from '../src/modules/notification/notification.service';
import {
  authHeader,
  closeAuthorizationMatrixE2EContext,
  createAuthorizationMatrixE2EContext,
  createUserAndLogin,
  type AuthorizationMatrixE2EContext,
  type TestUserSession,
} from './e2e/authorization-matrix/authorization-matrix-harness';

const MINE = '/notification-channels/mine';
const SHARED = '/notification-channels/shared';
const APP_URL = 'https://books.example.com';
const TOKEN = 'tk_never_shown_2342';
/** What readers are shown in place of the address the server sends to. */
const READER_SERVER = 'https://push.example.com';

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

const ROUTES: Array<{ method: Method; url: string }> = [
  { method: 'GET', url: MINE },
  { method: 'POST', url: MINE },
  { method: 'POST', url: `${MINE}/test` },
  { method: 'PATCH', url: `${MINE}/1` },
  { method: 'DELETE', url: `${MINE}/1` },
  { method: 'POST', url: `${MINE}/telegram/chats` },
  { method: 'POST', url: `${MINE}/1/telegram-link` },
  { method: 'POST', url: `${MINE}/1/telegram-link/check` },
  { method: 'POST', url: `${MINE}/1/code` },
  { method: 'POST', url: `${MINE}/1/confirm` },
  { method: 'GET', url: `${MINE}/device-key` },
  { method: 'PUT', url: `${MINE}/device` },
  { method: 'DELETE', url: `${MINE}/device` },
];

const READER = [Permission.NotificationAccess, Permission.BookRequestAccess];

describe('Personal notification channels (e2e)', { timeout: 60_000 }, () => {
  let ctx!: AuthorizationMatrixE2EContext;
  let admin!: TestUserSession;
  let approver!: TestUserSession;
  let maya!: TestUserSession;
  let tom!: TestUserSession;
  let ntfy!: Receiver;
  /** Every answer somebody got who does not manage the server: the address and the token of a shared channel are looked for in all of them. */
  const answers: string[] = [];
  const managers = new Set<TestUserSession | null>();
  const previousUrl = process.env.APP_URL;

  beforeAll(async () => {
    process.env.APP_URL = APP_URL;
    ctx = await createAuthorizationMatrixE2EContext();
    await ctx.db.delete(schema.notificationChannels);
    admin = await createUserAndLogin(ctx, { permissions: [...READER, Permission.ManageAppSettings, Permission.ApiKeys] });
    managers.add(admin);
    approver = await createUserAndLogin(ctx, { permissions: [...READER, Permission.ManageBookRequests] });
    maya = await createUserAndLogin(ctx, { permissions: READER });
    tom = await createUserAndLogin(ctx, { permissions: READER });
    await speaks(maya, 'de');
  }, 240_000);

  afterAll(async () => {
    await ctx.db.delete(schema.notificationChannels);
    await closeAuthorizationMatrixE2EContext(ctx);
    if (previousUrl === undefined) delete process.env.APP_URL;
    else process.env.APP_URL = previousUrl;
  });

  beforeEach(async () => {
    // The tests below share their readers, and make more than ten tests a minute.
    vi.spyOn(ctx.app.get(ChannelTestLimiter), 'take').mockReturnValue(null);
    ntfy = await startReceiver(respond(200, '{"id":"1"}'));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await settled();
    for (const session of [admin, approver, maya, tom]) {
      for (const { id } of (await list(session)).channels) await call(session, 'DELETE', `${MINE}/${id}`);
    }
    const { channels } = (await call(admin, 'GET', SHARED)).json() as { channels: SharedChannel[] };
    for (const { id } of channels) await call(admin, 'DELETE', `${SHARED}/${id}`);
    await settled();
    await ntfy.close();
  });

  async function settled(): Promise<void> {
    await ctx.app.get(ChannelDispatcher).idle();
    await ctx.app.get(ChannelWorker).idle();
  }

  const speaks = ({ userId }: TestUserSession, locale: Locale) =>
    ctx.db.insert(schema.userPreferences).values({ userId, category: 'locale', data: { locale } });

  async function call(session: TestUserSession | null, method: Method, url: string, payload?: unknown) {
    const response = await ctx.app.inject({
      method,
      url: `/api/v1${url}`,
      ...(session ? { headers: authHeader(session.accessToken) } : {}),
      ...(payload === undefined ? {} : { payload: payload as object }),
    });
    if (!managers.has(session)) answers.push(response.body);
    return response;
  }

  const list = async (session: TestUserSession) => (await call(session, 'GET', MINE)).json() as PersonalChannelList;
  const listed = async (session: TestUserSession, id: number) =>
    (await list(session)).channels.find((channel) => channel.id === id) as PersonalChannel;

  async function share(overrides: Record<string, unknown> = {}): Promise<SharedChannel> {
    const response = await call(admin, 'POST', SHARED, {
      service: 'ntfy',
      name: 'Home ntfy',
      events: { preset: 'custom', requestEvents: [], levels: {}, newBooks: 'off' },
      ntfy: { server: ntfy.url, topic: 'admins', token: TOKEN },
      openToReaders: true,
      readerConfig: { server: READER_SERVER },
      ...overrides,
    });
    expect(response.statusCode, response.body).toBe(201);
    return response.json() as SharedChannel;
  }

  const onShared = ({ id }: SharedChannel, topic: string, overrides: Partial<CreatePersonalChannelRequest> = {}): CreatePersonalChannelRequest => ({
    service: 'ntfy',
    sharedChannelId: id,
    name: 'Tablet',
    events: channelPresetEvents('requests_and_problems', 'personal'),
    ntfy: { topic },
    ...overrides,
  });

  async function create(session: TestUserSession, request: CreatePersonalChannelRequest): Promise<PersonalChannel> {
    const response = await call(session, 'POST', MINE, request);
    expect({ status: response.statusCode, body: response.body }).toMatchObject({ status: 201 });
    return response.json() as PersonalChannel;
  }

  async function requestBook(session: TestUserSession, values: Record<string, unknown> = {}): Promise<{ id: number; title: string }> {
    const title = `Mine ${randomUUID()}`;
    const response = await call(session, 'POST', '/book-requests', { title, mediaKind: 'ebook', authors: ['Fixture Author'], ...values });
    expect(response.statusCode, response.body).toBe(201);
    return { id: (response.json() as { request: { id: number } }).request.id, title };
  }

  const pushes = () =>
    ntfy.requests.map(({ body }) => JSON.parse(body.toString()) as { topic: string; title: string; message: string; click: string });
  const pausedNotices = ({ userId }: TestUserSession) =>
    ctx.db
      .select()
      .from(schema.notifications)
      .where(and(eq(schema.notifications.userId, userId), eq(schema.notifications.type, NotificationType.NotificationChannelPaused)));

  describe('who may', () => {
    it('refuses every route without a session, without notifications, and to a visitor of a demo', async () => {
      const without = await createUserAndLogin(ctx, { permissions: [Permission.BookRequestAccess] });
      const visitor = await createUserAndLogin(ctx, { permissions: [...READER, Permission.DemoRestricted] });
      for (const { method, url } of ROUTES) {
        const payload = method === 'GET' || method === 'DELETE' ? undefined : {};
        for (const [session, status] of [
          [null, 401],
          [without, 403],
          [visitor, 403],
        ] as const) {
          expect({ method, url, status: (await call(session, method, url, payload)).statusCode }).toEqual({ method, url, status });
        }
      }
    });

    it('refuses an API key', async () => {
      const settings = await ctx.app.inject({
        method: 'PUT',
        url: '/api/v1/app-settings/api-keys',
        headers: authHeader(ctx.adminToken),
        payload: { enabled: true, maxLifetimeDays: null },
      });
      expect(settings.statusCode, settings.body).toBe(200);
      const created = await call(admin, 'POST', '/api-keys', { name: 'Script', access: 'write', permissions: [Permission.NotificationAccess] });
      expect(created.statusCode, created.body).toBe(201);
      const { token } = created.json() as { token: string };
      for (const { method, url } of ROUTES) {
        const response = await ctx.app.inject({ method, url: `/api/v1${url}`, headers: { 'x-api-key': token } });
        expect({ method, url, status: response.statusCode }).toEqual({ method, url, status: 403 });
        expect(response.json().message).toMatch(/key/i);
      }
    });

    it('knows nothing of the channels of anybody else, whoever asks', async () => {
      const shared = await share();
      const { id } = await create(maya, onShared(shared, 'maya'));
      const strangers = [
        [tom, id],
        [admin, id],
        [maya, shared.id],
      ] as const;
      for (const [session, channelId] of strangers) {
        expect(await listed(session, channelId)).toBeUndefined();
        for (const [method, url, payload] of [
          ['PATCH', `${MINE}/${channelId}`, { name: 'Taken over' }],
          ['DELETE', `${MINE}/${channelId}`, undefined],
          ['POST', `${MINE}/test`, { channelId, service: 'ntfy' }],
        ] as const) {
          expect({ method, status: (await call(session, method, url, payload)).statusCode }).toEqual({ method, status: 404 });
        }
      }

      // Nor do the pages for the shared ones, where an admin could read along.
      await ctx.db
        .insert(schema.notificationDeliveries)
        .values({ channelId: id, event: 'scan_failed', facts: [{}], dueAt: new Date(Date.now() + 9e8) });
      const [{ id: deliveryId }] = await ctx.db.select().from(schema.notificationDeliveries).where(eq(schema.notificationDeliveries.channelId, id));
      expect((await call(admin, 'GET', `${SHARED}/deliveries`)).json()).toMatchObject({ items: [], total: 0 });
      expect((await call(admin, 'POST', `${SHARED}/deliveries/${deliveryId}/resend`)).statusCode).toBe(404);
      expect((await call(admin, 'GET', `${SHARED}/deliveries?channelId=${id}`)).statusCode).toBe(404);
      expect((await call(admin, 'PATCH', `${SHARED}/${id}`, { name: 'Taken over' })).statusCode).toBe(404);
      expect((await call(admin, 'DELETE', `${SHARED}/${id}`)).statusCode).toBe(404);
      expect(await listed(maya, id)).toMatchObject({ name: 'Tablet' });
      expect(ntfy.requests).toEqual([]);
    });
  });

  describe('an address of one’s own', () => {
    const PRIVATE = ['http://10.0.0.5', 'http://127.0.0.1:2586', 'http://localhost', 'http://[::1]', 'http://nas.local', 'http://169.254.169.254'];

    it.each(PRIVATE)('is refused when it is %s, for saving and for a test', async (address) => {
      for (const [service, destination, field] of [
        ['ntfy', { ntfy: { server: address, topic: 'maya' } }, 'server'],
        ['webhook', { webhook: { url: `${address}/hook`, signingSecret: `whsec_${Buffer.alloc(32, 1).toString('base64')}`, headers: [] } }, 'url'],
      ] as const) {
        const draft = { service, name: 'Home', events: channelPresetEvents('problems', 'personal'), ...destination };
        const test = { ...draft, name: undefined, events: undefined };
        for (const response of [await call(maya, 'POST', MINE, draft), await call(maya, 'POST', `${MINE}/test`, test)]) {
          expect(response.statusCode).toBe(400);
          // Nobody may have the last one, so there is no use in asking an admin for it.
          const errorCode = address === 'http://169.254.169.254' ? 'ADDRESS_NOT_ALLOWED' : 'ADDRESS_NOT_PUBLIC';
          expect(response.json()).toMatchObject({ errorCode, errorMeta: { field } });
        }
      }
      expect((await list(maya)).channels).toEqual([]);
    });

    it('is refused as well when a channel is changed to it, and never called when it got there by itself', async () => {
      const channel = await create(maya, {
        service: 'ntfy',
        name: 'Phone',
        events: channelPresetEvents('requests_and_problems', 'personal'),
        ntfy: { server: 'https://93.184.215.14', topic: 'maya' },
      });
      expect(channel).toMatchObject({
        usesShared: false,
        sharedChannel: null,
        ntfy: { server: 'https://93.184.215.14', topic: 'maya', hasSecret: false },
      });
      const moved = await call(maya, 'PATCH', `${MINE}/${channel.id}`, { ntfy: { server: ntfy.url } });
      expect(moved.json()).toMatchObject({ errorCode: 'ADDRESS_NOT_PUBLIC', errorMeta: { field: 'server' } });

      // As if a public name led into the home network since it was saved.
      await ctx.db
        .update(schema.notificationChannels)
        .set({ config: { server: ntfy.url, topic: 'maya' } })
        .where(eq(schema.notificationChannels.id, channel.id));
      await requestBook(maya);
      await approveNewest();
      await settled();
      // Tried again for a day like every address that does not work, and refused each time.
      const [stored] = await ctx.db.select().from(schema.notificationChannels).where(eq(schema.notificationChannels.id, channel.id));
      expect(stored).toMatchObject({ status: 'active', failingSince: expect.any(Date) });
      const [message] = await ctx.db.select().from(schema.notificationDeliveries).where(eq(schema.notificationDeliveries.channelId, channel.id));
      expect(message).toMatchObject({ status: 'waiting', tries: 1, errorCode: 'private_address' });
      expect(ntfy.requests).toEqual([]);
      // Before anything lists it: the last test looks for this address in every answer.
      expect((await call(maya, 'DELETE', `${MINE}/${channel.id}`)).statusCode).toBe(204);
    });

    it('may be in the home network for somebody who manages the server, for as long as they do', async () => {
      const manager = await createUserAndLogin(ctx, { permissions: [...READER, Permission.ManageBookRequests, Permission.ManageAppSettings] });
      managers.add(manager);
      const response = await call(manager, 'POST', MINE, {
        service: 'ntfy',
        name: 'NAS',
        events: channelPresetEvents('requests_and_problems', 'personal'),
        ntfy: { server: ntfy.url, topic: 'manager' },
      });
      expect(response.statusCode, response.body).toBe(201);
      const { id } = response.json() as PersonalChannel;
      expect((await call(manager, 'POST', `${MINE}/test`, { channelId: id, service: 'ntfy' })).json()).toMatchObject({
        ok: true,
        host: new URL(ntfy.url).host,
      });

      await ctx.db
        .delete(schema.userPermissions)
        .where(and(eq(schema.userPermissions.userId, manager.userId), eq(schema.userPermissions.permissionName, Permission.ManageAppSettings)));
      await requestBook(maya);
      await settled();
      const [message] = await ctx.db.select().from(schema.notificationDeliveries).where(eq(schema.notificationDeliveries.channelId, id));
      expect(message).toMatchObject({ status: 'waiting', tries: 1, errorCode: 'private_address' });
      expect(ntfy.requests).toHaveLength(1);
      await ctx.db.delete(schema.notificationChannels).where(eq(schema.notificationChannels.id, id));
    });
  });

  /** The way a book request ends well for its reader, without a download client. */
  async function approveNewest(): Promise<void> {
    const [request] = await ctx.db.select().from(schema.bookRequests).where(eq(schema.bookRequests.userId, maya.userId));
    await ctx.app.get(NotificationService).notify({
      type: NotificationType.BookRequestApproved,
      title: 'Approved',
      actionUrl: '/requests',
      scope: { kind: 'users', userIds: [maya.userId] },
      facts: { request: { id: request.id, status: 'approved', formats: ['ebook'] }, book: { title: request.title } },
    });
  }

  describe('a shared service', () => {
    it('is offered by name, with the address for readers and nothing else', async () => {
      const shared = await share();
      await share({ name: 'Only for admins', openToReaders: false, ntfy: { server: ntfy.url, topic: 'closed' } });
      expect(await list(maya)).toEqual({
        channels: [],
        deviceAlerts: true,
        // Email and Apprise only through a channel an admin shares.
        services: ['webhook', 'ntfy', 'discord', 'pushover', 'telegram'],
        offered: [{ channelId: shared.id, service: 'ntfy', name: 'Home ntfy', readerConfig: { server: READER_SERVER } }],
        linkBase: APP_URL,
        maxChannels: 20,
      });
    });

    it('needs that address before it can be opened', async () => {
      const closed = await share({ openToReaders: false, readerConfig: {} });
      const opened = await call(admin, 'PATCH', `${SHARED}/${closed.id}`, { openToReaders: true });
      expect(opened.statusCode).toBe(400);
      expect(opened.json()).toMatchObject({ errorCode: 'CHANNEL_INVALID', errorMeta: { field: 'readerConfig.server' } });
      const both = await call(admin, 'PATCH', `${SHARED}/${closed.id}`, { openToReaders: true, readerConfig: { server: READER_SERVER } });
      expect(both.json()).toMatchObject({ openToReaders: true, readerConfig: { server: READER_SERVER } });
    });

    it('delivers to a server at home, to each reader in their own language', async () => {
      const shared = await share();
      const draft = await call(maya, 'POST', `${MINE}/test`, { service: 'ntfy', sharedChannelId: shared.id, ntfy: { topic: 'maya-7f3k' } });
      expect(draft.json()).toEqual({
        ok: true,
        code: null,
        status: 200,
        durationMs: expect.any(Number),
        host: null,
        restarted: false,
      } satisfies ChannelTestResult);
      expect(ntfy.requests[0].headers.authorization).toBe(`Bearer ${TOKEN}`);

      const mine = await create(maya, onShared(shared, 'maya-7f3k'));
      expect(mine).toMatchObject({
        usesShared: true,
        readerPart: { ntfy: { topic: 'maya-7f3k' } },
        sharedChannel: { channelId: shared.id, name: 'Home ntfy', readerConfig: { server: READER_SERVER } },
      });
      expect(mine).not.toHaveProperty('ntfy');
      await create(tom, onShared(shared, 'tom-2b9x'));
      ntfy.requests.length = 0;

      const compose = vi.spyOn(ctx.app.get(ChannelOutgoing), 'compose');
      const facts = { request: { id: 7, status: 'approved', formats: ['ebook'] }, book: { title: 'Dune' }, requestedBy: 'Maya' };
      await ctx.app.get(NotificationService).notify({
        type: NotificationType.BookRequestApproved,
        title: 'Approved',
        actionUrl: '/requests',
        scope: { kind: 'users', userIds: [maya.userId, tom.userId] },
        facts,
      });
      await settled();
      const byTopic = Object.fromEntries(pushes().map((push) => [push.topic, push]));
      expect(Object.keys(byTopic).sort()).toEqual(['maya-7f3k', 'tom-2b9x']);
      expect(byTopic['tom-2b9x'].title).toBe('Dune was approved');
      // The catalogs of other languages are translated later, so this looks at what is asked for.
      expect(compose.mock.calls.map(([, { locale }]) => locale).sort()).toEqual(['de', 'en']);
      expect(byTopic['maya-7f3k'].click).toBe(`${APP_URL}/requests`);
      expect(await listed(maya, mine.id)).toMatchObject({ lastDelivery: { status: 'delivered', facts: [] }, waitingCount: 0 });
    });

    it.each([
      ['x/../../add/family', 'CHANNEL_INVALID'],
      ['maya?priority=5', 'CHANNEL_INVALID'],
      ['', 'CHANNEL_INVALID'],
      ['admins', 'DESTINATION_TAKEN'],
      ['also-shared', 'DESTINATION_TAKEN'],
    ])('refuses the topic "%s"', async (topic, errorCode) => {
      const shared = await share();
      await share({ name: 'Second', openToReaders: false, ntfy: { server: ntfy.url, topic: 'also-shared' } });
      const { id } = await create(maya, onShared(shared, 'maya'));
      for (const response of [
        await call(maya, 'POST', MINE, onShared(shared, topic)),
        await call(maya, 'POST', `${MINE}/test`, { service: 'ntfy', sharedChannelId: shared.id, ntfy: { topic } }),
        await call(maya, 'POST', `${MINE}/test`, { service: 'ntfy', channelId: id, ntfy: { topic } }),
        await call(maya, 'PATCH', `${MINE}/${id}`, { ntfy: { topic } }),
      ]) {
        expect(response.statusCode).toBe(400);
        expect(response.json()).toMatchObject({ errorCode, errorMeta: { field: 'topic' } });
      }
      expect(ntfy.requests).toEqual([]);
    });

    it('takes neither a server nor a token from a reader, or its own token would go to an address they choose', async () => {
      const shared = await share();
      const evil = await startReceiver(respond(200));
      const { id } = await create(maya, onShared(shared, 'maya'));
      for (const [ntfyInput, field] of [
        [{ topic: 'maya', server: evil.url }, 'server'],
        [{ topic: 'maya', token: 'tk_mine' }, 'token'],
      ] as const) {
        for (const response of [
          await call(maya, 'POST', MINE, onShared(shared, 'maya', { ntfy: ntfyInput })),
          await call(maya, 'POST', `${MINE}/test`, { service: 'ntfy', channelId: id, ntfy: ntfyInput }),
          await call(maya, 'PATCH', `${MINE}/${id}`, { ntfy: ntfyInput }),
        ]) {
          expect(response.json()).toMatchObject({ errorCode: 'CHANNEL_INVALID', errorMeta: { field } });
        }
      }
      expect(evil.requests).toEqual([]);
      await evil.close();
    });

    it('cannot be used when it is closed, not shared, or another service', async () => {
      const closed = await share({ openToReaders: false });
      const open = await share({ name: 'Open', ntfy: { server: ntfy.url, topic: 'open' } });
      const theirs = await create(tom, onShared(open, 'tom'));
      const webhook = { url: 'https://example.com', signingSecret: `whsec_${Buffer.alloc(32, 1).toString('base64')}`, headers: [] };
      for (const request of [
        onShared(closed, 'maya'),
        onShared({ id: theirs.id } as SharedChannel, 'maya'),
        onShared({ id: 2_000_000_000 } as SharedChannel, 'maya'),
        { ...onShared(open, 'maya'), service: 'webhook' as const, ntfy: undefined, webhook },
      ]) {
        const test = { ...request, name: undefined, events: undefined };
        for (const response of [await call(maya, 'POST', MINE, request), await call(maya, 'POST', `${MINE}/test`, test)]) {
          expect(response.statusCode).toBe(409);
          expect(response.json()).toMatchObject({ errorCode: 'SHARED_CHANNEL_UNAVAILABLE' });
        }
      }
      expect(ntfy.requests).toEqual([]);
    });

    it('stops the channels of its readers when it is closed, tells them, and starts them when it is open again', async () => {
      const shared = await share();
      const { id } = await create(maya, onShared(shared, 'maya'));
      const before = (await pausedNotices(maya)).length;
      const closed = await call(admin, 'PATCH', `${SHARED}/${shared.id}`, { openToReaders: false });
      expect(closed.statusCode).toBe(200);

      expect(await listed(maya, id)).toMatchObject({ status: 'paused', pauseReason: 'base_unavailable', usesShared: true, sharedChannel: null });
      const notices = await pausedNotices(maya);
      expect(notices).toHaveLength(before + 1);
      expect(notices.at(-1)).toMatchObject({
        actionUrl: '/settings/notifications?tab=channels',
        meta: { channelId: id, channelName: 'Tablet', service: 'ntfy', shared: false, code: 'base_unavailable' },
      });
      expect(await pausedNotices(tom)).toEqual([]);

      for (const response of [
        await call(maya, 'PATCH', `${MINE}/${id}`, { status: 'active' }),
        await call(maya, 'PATCH', `${MINE}/${id}`, { ntfy: { topic: 'other' } }),
        await call(maya, 'POST', `${MINE}/test`, { channelId: id, service: 'ntfy' }),
      ]) {
        expect(response.statusCode).toBe(409);
        expect(response.json()).toMatchObject({ errorCode: 'SHARED_CHANNEL_UNAVAILABLE' });
      }
      const renamed = await call(maya, 'PATCH', `${MINE}/${id}`, { name: 'Old tablet', ntfy: { topic: 'maya' } });
      expect(renamed.json()).toMatchObject({ name: 'Old tablet', status: 'paused' });

      await call(admin, 'PATCH', `${SHARED}/${shared.id}`, { openToReaders: true });
      expect(await listed(maya, id)).toMatchObject({ status: 'active', pauseReason: null, sharedChannel: { channelId: shared.id } });
    });

    it('leaves channels behind that know they used it when it is deleted', async () => {
      const shared = await share();
      const { id } = await create(maya, onShared(shared, 'maya'));
      expect((await call(admin, 'DELETE', `${SHARED}/${shared.id}`)).statusCode).toBe(204);
      expect(await listed(maya, id)).toMatchObject({
        status: 'paused',
        pauseReason: 'base_unavailable',
        usesShared: true,
        sharedChannel: null,
        readerPart: { ntfy: { topic: 'maya' } },
      });
      expect((await call(maya, 'PATCH', `${MINE}/${id}`, { status: 'active' })).statusCode).toBe(409);
      expect((await call(maya, 'DELETE', `${MINE}/${id}`)).statusCode).toBe(204);
    });

    it('runs again after a test of what is saved', async () => {
      const shared = await share();
      const { id } = await create(maya, onShared(shared, 'maya'));
      await ctx.db
        .update(schema.notificationChannels)
        .set({ status: 'paused', pauseReason: 'forbidden', pausedAt: new Date() })
        .where(eq(schema.notificationChannels.id, id));
      const other = await call(maya, 'POST', `${MINE}/test`, { channelId: id, service: 'ntfy', ntfy: { topic: 'other' } });
      expect(other.json()).toMatchObject({ ok: true, restarted: false });
      const saved = await call(maya, 'POST', `${MINE}/test`, { channelId: id, service: 'ntfy' });
      expect(saved.json()).toMatchObject({ ok: true, restarted: true });
      expect(await listed(maya, id)).toMatchObject({ status: 'active' });
    });

    it('runs again for all its readers once an admin has it working, without telling them again', async () => {
      const shared = await share();
      const [mine, theirs] = [await create(maya, onShared(shared, 'maya')), await create(tom, onShared(shared, 'tom'))];
      const silent = { status: 'paused', pauseReason: 'timed_out', pausedAt: new Date() } as const;
      const pause = () =>
        ctx.db
          .update(schema.notificationChannels)
          .set(silent)
          .where(inArray(schema.notificationChannels.id, [shared.id, mine.id, theirs.id]));
      const before = (await pausedNotices(maya)).length;

      await pause();
      const tested = await call(admin, 'POST', `${SHARED}/test`, { channelId: shared.id, service: 'ntfy' });
      expect(tested.json()).toMatchObject({ ok: true, restarted: true });
      for (const [reader, { id }] of [
        [maya, mine],
        [tom, theirs],
      ] as const) {
        expect(await listed(reader, id)).toMatchObject({ status: 'active', pauseReason: null });
      }

      await pause();
      expect((await call(admin, 'PATCH', `${SHARED}/${shared.id}`, { status: 'active' })).statusCode).toBe(200);
      expect(await listed(maya, mine.id)).toMatchObject({ status: 'active', pauseReason: null });
      expect(await pausedNotices(maya)).toHaveLength(before);
      await call(maya, 'POST', `${MINE}/test`, { channelId: mine.id, service: 'ntfy' });
      expect(await listed(tom, theirs.id)).toMatchObject({ status: 'active' });
    });
  });

  describe('what is sent', () => {
    it('is what concerns the reader, and not what they did themselves', async () => {
      const shared = await share({ events: channelPresetEvents('requests_and_problems', 'shared') });
      await create(maya, onShared(shared, 'maya'));
      await create(tom, onShared(shared, 'tom'));
      await create(approver, onShared(shared, 'approver', { events: channelPresetEvents('requests_and_problems', 'personal') }));
      const heard = async (work: () => Promise<{ title: string }>) => {
        await ctx.db.delete(schema.notificationDeliveries);
        ntfy.requests.length = 0;
        const { title } = await work();
        await settled();
        expect(pushes().every((push) => `${push.title} ${push.message}`.includes(title))).toBe(true);
        return pushes()
          .map(({ topic }) => topic)
          .sort();
      };

      expect(await heard(() => requestBook(maya))).toEqual(['admins', 'approver']);
      // Their own, so the bell has it and the phone does not. The household still hears of it.
      expect(await heard(() => requestBook(approver))).toEqual(['admins']);
      // Filed for somebody else, as a bot of an admin does, it is that reader's.
      expect(await heard(() => requestBook(approver, { userId: maya.userId }))).toEqual(['admins', 'approver']);
    });

    it('grows with the rights of its reader when they chose a preset, and not when they chose by hand', async () => {
      const shared = await share();
      const reader = await createUserAndLogin(ctx, { permissions: READER });
      const everything = await create(reader, onShared(shared, 'everything', { events: channelPresetEvents('everything', 'personal') }));
      const events = { ...channelPresetEvents('everything', 'personal'), preset: 'custom' as const, requestEvents: [] };
      await create(reader, onShared(shared, 'by-hand', { events }));
      // As a version saved it that knew fewer events.
      await ctx.db
        .update(schema.notificationChannels)
        .set({ events: { preset: 'everything', requestEvents: [], levels: {}, newBooks: 'off' } })
        .where(eq(schema.notificationChannels.id, everything.id));
      expect((await listed(reader, everything.id)).events).toEqual(channelPresetEvents('everything', 'personal'));

      await requestBook(maya);
      await settled();
      expect(pushes()).toEqual([]);
      await ctx.db.insert(schema.userPermissions).values({ userId: reader.userId, permissionName: Permission.ManageBookRequests });
      const { title } = await requestBook(maya);
      await settled();
      expect(pushes()).toEqual([expect.objectContaining({ topic: 'everything', message: expect.stringContaining(title) })]);
      await ctx.db.delete(schema.users).where(eq(schema.users.id, reader.userId));
    });

    it.each([
      ['read-alouds for many books', Permission.LibraryGenerateReadAloud, NotificationType.BulkRunCompleted, { kind: 'book-read-aloud', total: 4 }],
      ['story guides for many books', Permission.LibraryGenerateStoryGuide, NotificationType.BulkRunFailed, { kind: 'book-story-guide' }],
      ['the files of a library', Permission.ManageLibraries, NotificationType.BulkRenameCompleted, { succeeded: 4, failed: 0 }],
    ])('tells somebody who may start it about %s', async (_, permission, type, facts) => {
      const shared = await share();
      const starter = await createUserAndLogin(ctx, { permissions: [Permission.NotificationAccess, permission] });
      for (const [topic, reader] of [
        ['starter', starter],
        ['maya', maya],
      ] as const) {
        await create(reader, onShared(shared, topic, { events: channelPresetEvents('everything', 'personal') }));
        await ctx.app.get(NotificationService).notify({ type, title: 'Done', scope: { kind: 'user', userId: reader.userId }, facts });
      }
      await settled();
      expect(pushes().map(({ topic }) => topic)).toEqual(['starter']);
      await ctx.db.delete(schema.users).where(eq(schema.users.id, starter.userId));
    });

    it('leaves out what a reader may not have, whatever their form says', async () => {
      const shared = await share();
      const everything = channelPresetEvents('everything', 'personal');
      expect(everything.levels.scanning).toBe(NotificationLevel.All);
      const { id } = await create(maya, onShared(shared, 'maya', { events: everything }));
      await ctx.app.get(NotificationService).notify({
        type: NotificationType.MigrationCompleted,
        title: 'Done',
        scope: { kind: 'user', userId: maya.userId },
        facts: {},
      });
      await settled();
      expect(await ctx.db.select().from(schema.notificationDeliveries).where(eq(schema.notificationDeliveries.channelId, id))).toEqual([]);
    });
  });

  describe('the limits', () => {
    it('is twenty channels for each reader, also when they are saved together', async () => {
      const shared = await share();
      const made = await Promise.all(Array.from({ length: 23 }, (_, index) => call(maya, 'POST', MINE, onShared(shared, `maya-${index}`))));
      expect(made.filter(({ statusCode }) => statusCode === 201)).toHaveLength(20);
      const refused = made.filter(({ statusCode }) => statusCode === 409);
      expect(refused).toHaveLength(3);
      expect(refused[0].json()).toMatchObject({ errorCode: 'CHANNEL_LIMIT_REACHED', errorMeta: { limit: 20 } });
      await create(tom, onShared(shared, 'tom'));
    });

    it('is ten tests a minute, counted before anything is looked up', async () => {
      vi.restoreAllMocks();
      const busy = await createUserAndLogin(ctx, { permissions: READER });
      const shared = await share();
      const test = { service: 'ntfy', sharedChannelId: shared.id, ntfy: { topic: 'busy' } };
      const lookup = { service: 'ntfy', ntfy: { server: 'http://10.0.0.5', topic: 'busy' } };
      for (let index = 0; index < 5; index += 1) {
        expect((await call(busy, 'POST', `${MINE}/test`, test)).statusCode).toBe(200);
        expect((await call(busy, 'POST', `${MINE}/test`, lookup)).statusCode).toBe(400);
      }
      for (const payload of [test, lookup]) {
        const refused = await call(busy, 'POST', `${MINE}/test`, payload);
        expect(refused.statusCode).toBe(429);
        expect(refused.json()).toMatchObject({ errorCode: 'TEST_LIMIT_REACHED' });
      }
      expect(ntfy.requests).toHaveLength(5);
    });

    it('counts saving a new address like a test, or it would tell which names the home network knows', async () => {
      vi.restoreAllMocks();
      const busy = await createUserAndLogin(ctx, { permissions: READER });
      const own = (server: string) => ({
        service: 'ntfy',
        name: 'Own',
        events: channelPresetEvents('problems', 'personal'),
        ntfy: { server, topic: 'busy' },
      });
      const ids: number[] = [];
      for (let index = 0; index < 5; index += 1) {
        const made = await call(busy, 'POST', MINE, own(`https://nas-${index}.invalid`));
        expect(made.statusCode, made.body).toBe(201);
        ids.push((made.json() as PersonalChannel).id);
        expect((await call(busy, 'POST', MINE, own('http://localhost'))).statusCode).toBe(400);
      }
      const url = `${MINE}/${ids[0]}`;
      for (const refused of [
        await call(busy, 'POST', MINE, own('https://nas.invalid')),
        await call(busy, 'PATCH', url, { ntfy: { server: 'http://localhost', topic: 'busy' } }),
      ]) {
        expect(refused.statusCode).toBe(429);
        expect(refused.json()).toMatchObject({ errorCode: 'TEST_LIMIT_REACHED' });
      }
      // The address as it is asks for nothing new, and neither does a topic of a shared channel.
      expect((await call(busy, 'PATCH', url, { name: 'Renamed', ntfy: { server: 'https://nas-0.invalid', topic: 'busy' } })).statusCode).toBe(200);
      expect((await call(busy, 'POST', MINE, onShared(await share(), 'busy'))).statusCode).toBe(201);
    });
  });

  it.each([
    { locale: 'de' },
    { openToReaders: true },
    { readerConfig: { server: 'https://example.com' } },
    { userId: 1 },
    { usesShared: false },
    { hideDetails: null },
    { status: 'paused' },
    { events: { preset: 'custom', requestEvents: [], levels: {}, newBooks: [1] } },
    { events: { preset: 'custom', requestEvents: [], levels: { channels: 'all' }, newBooks: 'off' } },
    { events: { preset: 'custom', requestEvents: ['scan_failed'], levels: {}, newBooks: 'off' } },
  ])('refuses %j', async (change) => {
    const shared = await share();
    const { id } = await create(maya, onShared(shared, 'maya'));
    expect((await call(maya, 'POST', MINE, { ...onShared(shared, 'maya-2'), ...change })).statusCode).toBe(400);
    expect((await call(maya, 'PATCH', `${MINE}/${id}`, change)).statusCode).toBe(400);
    expect((await call(maya, 'PATCH', `${MINE}/${id}`, { sharedChannelId: shared.id })).statusCode).toBe(400);
  });

  it('goes with the account', async () => {
    const leaving = await createUserAndLogin(ctx, { permissions: READER });
    const { id } = await create(leaving, onShared(await share(), 'leaving'));
    await ctx.db.delete(schema.users).where(inArray(schema.users.id, [leaving.userId]));
    expect(await ctx.db.select().from(schema.notificationChannels).where(eq(schema.notificationChannels.id, id))).toEqual([]);
  });

  it('has told no reader the address or the token of a shared channel, in any answer so far', () => {
    expect(answers.length).toBeGreaterThan(100);
    const all = answers.join('\n');
    // Only what they typed themselves may hold an address of this machine, and no answer repeats it.
    expect(all).not.toContain(TOKEN);
    expect(all).not.toContain('127.0.0.1');
    expect(all).not.toContain('hasSecret":true');
    expect(all).toContain(READER_SERVER);
  });
});
