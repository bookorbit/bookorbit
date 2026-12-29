import { createHmac, randomBytes, randomUUID } from 'crypto';
import { and, eq, like } from 'drizzle-orm';
import {
  AuditAction,
  NotificationType,
  Permission,
  channelPresetEvents,
  type ChannelDeliveryPage,
  type ChannelTestResult,
  type CreateSharedChannelRequest,
  type NotificationPage,
  type SharedChannel,
  type SharedChannelList,
} from '@bookorbit/types';

import * as schema from '../src/db/schema';
import { ChannelDispatcher } from '../src/modules/notification/channels/channel-dispatcher.service';
import { ChannelWorker } from '../src/modules/notification/channels/channel-worker.service';
import { respond, startReceiver, type ReceivedRequest, type Receiver } from '../src/modules/notification/channels/testing/receiver';
import {
  authHeader,
  closeAuthorizationMatrixE2EContext,
  createAuthorizationMatrixE2EContext,
  createUserAndLogin,
  type AuthorizationMatrixE2EContext,
  type TestUserSession,
} from './e2e/authorization-matrix/authorization-matrix-harness';

const BASE = '/notification-channels/shared';
const APP_URL = 'https://books.example.com';
const SIGNING_KEY = randomBytes(32);
/** Everything that must never come back out: looked for in every answer, the audit log and the tables. */
const SECRETS = {
  path: 'hook-path-4711',
  signingSecret: `whsec_${SIGNING_KEY.toString('base64')}`,
  header: 'header-value-0815',
  token: 'tk_never_shown_2342',
};

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';

const ROUTES: Array<{ method: Method; url: string }> = [
  { method: 'GET', url: BASE },
  { method: 'POST', url: BASE },
  { method: 'PATCH', url: `${BASE}/1` },
  { method: 'DELETE', url: `${BASE}/1` },
  { method: 'POST', url: `${BASE}/test` },
  { method: 'GET', url: `${BASE}/deliveries` },
  { method: 'POST', url: `${BASE}/deliveries/${randomUUID()}/resend` },
  { method: 'POST', url: `${BASE}/telegram/chats` },
  { method: 'GET', url: `${BASE}/mail-servers` },
];

function signatureIsValid({ headers, body }: ReceivedRequest): boolean {
  const signed = `${String(headers['webhook-id'])}.${String(headers['webhook-timestamp'])}.${body.toString('utf8')}`;
  return headers['webhook-signature'] === `v1,${createHmac('sha256', SIGNING_KEY).update(signed).digest('base64')}`;
}

describe('Shared notification channels (e2e)', { timeout: 60_000 }, () => {
  let ctx!: AuthorizationMatrixE2EContext;
  let admin!: TestUserSession;
  let otherAdmin!: TestUserSession;
  let reader!: TestUserSession;
  let hook!: Receiver;
  let ntfy!: Receiver;
  const answers: string[] = [];
  const previousUrl = process.env.APP_URL;

  beforeAll(async () => {
    process.env.APP_URL = APP_URL;
    ctx = await createAuthorizationMatrixE2EContext();
    await ctx.db.delete(schema.notificationChannels);
    admin = await createUserAndLogin(ctx, { permissions: [Permission.ManageAppSettings, Permission.ApiKeys] });
    otherAdmin = await createUserAndLogin(ctx, { permissions: [Permission.ManageAppSettings] });
    reader = await createUserAndLogin(ctx, { permissions: [Permission.BookRequestAccess] });
  }, 240_000);

  afterAll(async () => {
    await ctx.db.delete(schema.notificationChannels);
    await closeAuthorizationMatrixE2EContext(ctx);
    if (previousUrl === undefined) delete process.env.APP_URL;
    else process.env.APP_URL = previousUrl;
  });

  beforeEach(async () => {
    hook = await startReceiver(respond(200));
    ntfy = await startReceiver(respond(200, '{"id":"1"}'));
  });

  afterEach(async () => {
    const { channels } = (await call(admin, 'GET', BASE)).json() as SharedChannelList;
    for (const { id } of channels) await call(admin, 'DELETE', `${BASE}/${id}`);
    await settled();
    await Promise.all([hook.close(), ntfy.close()]);
  });

  /** Until every event is in the queues, and what is due has been sent. */
  async function settled(): Promise<void> {
    await ctx.app.get(ChannelDispatcher).idle();
    await ctx.app.get(ChannelWorker).idle();
  }

  async function call(session: TestUserSession | null, method: Method, url: string, payload?: unknown) {
    const response = await ctx.app.inject({
      method,
      url: `/api/v1${url}`,
      ...(session ? { headers: authHeader(session.accessToken) } : {}),
      ...(payload === undefined ? {} : { payload: payload as object }),
    });
    answers.push(response.body);
    return response;
  }

  const webhook = (overrides: Partial<CreateSharedChannelRequest> = {}): CreateSharedChannelRequest => ({
    service: 'webhook',
    name: 'Automation',
    events: channelPresetEvents('requests_and_problems', 'shared'),
    webhook: {
      url: `${hook.url}/${SECRETS.path}`,
      signingSecret: SECRETS.signingSecret,
      headers: [{ name: 'X-Api-Key', value: SECRETS.header }],
    },
    ...overrides,
  });
  const ntfyChannel = (overrides: Partial<CreateSharedChannelRequest> = {}): CreateSharedChannelRequest => ({
    service: 'ntfy',
    name: 'Family',
    events: channelPresetEvents('requests_and_problems', 'shared'),
    ntfy: { server: ntfy.url, topic: 'books', token: SECRETS.token },
    ...overrides,
  });

  async function create(request: CreateSharedChannelRequest): Promise<SharedChannel> {
    const response = await call(admin, 'POST', BASE, request);
    expect({ status: response.statusCode, body: response.body }).toMatchObject({ status: 201 });
    return response.json() as SharedChannel;
  }

  async function requestBook(title = `Channels ${randomUUID()}`): Promise<{ id: number; title: string }> {
    const response = await call(reader, 'POST', '/book-requests', { title, mediaKind: 'ebook', authors: ['Fixture Author'] });
    expect(response.statusCode).toBe(201);
    return { id: (response.json() as { request: { id: number } }).request.id, title };
  }

  const log = async (query = '') => (await call(admin, 'GET', `${BASE}/deliveries${query}`)).json() as ChannelDeliveryPage;
  const listed = async (id: number) =>
    ((await call(admin, 'GET', BASE)).json() as SharedChannelList).channels.find((channel) => channel.id === id) as SharedChannel;

  describe('who may', () => {
    it('refuses every route without a session, and without the permission', async () => {
      for (const { method, url } of ROUTES) {
        const payload = method === 'GET' || method === 'DELETE' ? undefined : {};
        expect({ method, url, status: (await call(null, method, url, payload)).statusCode }).toEqual({ method, url, status: 401 });
        expect({ method, url, status: (await call(reader, method, url, payload)).statusCode }).toEqual({ method, url, status: 403 });
      }
    });

    it('refuses an API key, also one of an admin', async () => {
      const settings = await ctx.app.inject({
        method: 'PUT',
        url: '/api/v1/app-settings/api-keys',
        headers: authHeader(ctx.adminToken),
        payload: { enabled: true, maxLifetimeDays: null },
      });
      expect(settings.statusCode, settings.body).toBe(200);
      const created = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/api-keys',
        headers: authHeader(admin.accessToken),
        payload: { name: 'Script', access: 'write', permissions: [Permission.ManageAppSettings] },
      });
      expect(created.statusCode, created.body).toBe(201);
      const { token } = created.json() as { token: string };
      for (const { method, url } of ROUTES) {
        const response = await ctx.app.inject({ method, url: `/api/v1${url}`, headers: { 'x-api-key': token } });
        expect({ method, url, status: response.statusCode }).toEqual({ method, url, status: 403 });
        expect(response.json().message).toMatch(/key/i);
      }
    });
  });

  describe('setting up', () => {
    it('says what can be set up', async () => {
      const list = (await call(admin, 'GET', BASE)).json() as SharedChannelList;
      expect(list).toEqual({
        channels: [],
        services: ['webhook', 'ntfy', 'discord', 'pushover', 'apprise', 'telegram', 'email'],
        linkBase: APP_URL,
        maxChannels: 50,
      });
    });

    it('tests a draft before it is saved, and saves nothing', async () => {
      const { service, webhook: draft } = webhook();
      const response = await call(admin, 'POST', `${BASE}/test`, { service, webhook: draft });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        ok: true,
        code: null,
        status: 200,
        durationMs: expect.any(Number),
        host: new URL(hook.url).host,
        restarted: false,
      });
      expect(signatureIsValid(hook.requests[0])).toBe(true);
      expect(JSON.parse(hook.requests[0].body.toString())).toMatchObject({ type: 'test', data: { url: APP_URL + '/' } });
      expect(hook.requests[0].headers['x-api-key']).toBe(SECRETS.header);

      expect(await ctx.db.select().from(schema.notificationChannels)).toEqual([]);
      expect((await log()).total).toBe(0);
    });

    it('says what went wrong with a test, without what the service wrote', async () => {
      ntfy.answers.splice(0, 1, respond(401, '{"error":"unauthorized, token tk_never_shown_2342"}'));
      const { service, ntfy: draft } = ntfyChannel();
      const refused = (await call(admin, 'POST', `${BASE}/test`, { service, ntfy: draft })).json() as ChannelTestResult;
      expect(refused).toMatchObject({ ok: false, code: 'unauthorized', status: 401 });

      await ntfy.close();
      const down = (await call(admin, 'POST', `${BASE}/test`, { service, ntfy: draft })).json() as ChannelTestResult;
      expect(down).toMatchObject({ ok: false, code: 'unreachable', status: null });
    });

    it('stores the secrets apart and sealed', async () => {
      const channel = await create(webhook());
      expect(channel).toMatchObject({
        service: 'webhook',
        name: 'Automation',
        status: 'active',
        locale: 'en',
        hideDetails: false,
        openToReaders: false,
        webhook: { host: new URL(hook.url).host, headerNames: ['X-Api-Key'], hasSecret: true },
        lastDelivery: null,
        waitingCount: 0,
      });
      const [row] = await ctx.db.select().from(schema.notificationChannels).where(eq(schema.notificationChannels.id, channel.id));
      expect(row.config).toEqual({ host: new URL(hook.url).host, headerNames: ['X-Api-Key'] });
      for (const secret of Object.values(SECRETS)) expect(JSON.stringify(row)).not.toContain(secret);
    });

    it('never uses a saved secret with another address, neither when saving nor when testing', async () => {
      const elsewhere = await startReceiver();
      const hookChannel = await create(webhook());
      const pushChannel = await create(ntfyChannel());
      const attempts = [
        { channel: hookChannel, change: { webhook: { url: `${elsewhere.url}/x` } }, field: 'signingSecret' },
        { channel: hookChannel, change: { webhook: { url: `${elsewhere.url}/x`, signingSecret: SECRETS.signingSecret } }, field: 'headers' },
        { channel: pushChannel, change: { ntfy: { server: elsewhere.url } }, field: 'token' },
      ];
      for (const { channel, change, field } of attempts) {
        for (const response of [
          await call(admin, 'PATCH', `${BASE}/${channel.id}`, change),
          await call(admin, 'POST', `${BASE}/test`, { channelId: channel.id, service: channel.service, ...change }),
        ]) {
          expect(response.statusCode).toBe(400);
          expect(response.json()).toMatchObject({ errorCode: 'SECRET_REQUIRED', errorMeta: { field } });
        }
      }
      await elsewhere.close();
      expect(elsewhere.requests).toEqual([]);
    });

    it('keeps what was not sent, and tests what is saved without having it sent again', async () => {
      const channel = await create(ntfyChannel());
      const renamed = await call(admin, 'PATCH', `${BASE}/${channel.id}`, { name: ' Everybody ', ntfy: { topic: 'more' } });
      expect(renamed.json()).toMatchObject({ name: 'Everybody', ntfy: { server: ntfy.url, topic: 'more', hasSecret: true } });

      const tested = await call(admin, 'POST', `${BASE}/test`, { channelId: channel.id, service: 'ntfy', locale: 'de' });
      expect(tested.json()).toMatchObject({ ok: true, restarted: false });
      expect(ntfy.requests[0].headers.authorization).toBe(`Bearer ${SECRETS.token}`);
      expect(JSON.parse(ntfy.requests[0].body.toString())).toMatchObject({ topic: 'more' });
    });

    it.each([
      [
        'a link-local address',
        { service: 'webhook', webhook: { url: 'http://169.254.169.254/', signingSecret: SECRETS.signingSecret } },
        'ADDRESS_NOT_ALLOWED',
      ],
      ['no settings at all', { service: 'ntfy' }, 'CHANNEL_INVALID'],
      ['a service that is turned on in a browser', { service: 'web_push' }, 'SERVICE_UNAVAILABLE'],
      [
        'a webhook that readers should use',
        { service: 'webhook', webhook: { url: 'https://example.com', signingSecret: SECRETS.signingSecret }, openToReaders: true },
        'SERVICE_NOT_SHAREABLE',
      ],
    ])('refuses %s with a code', async (_, change, errorCode) => {
      const events = channelPresetEvents('problems', 'shared');
      const response = await call(admin, 'POST', BASE, { name: 'Refused', events, ...change });
      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ errorCode });
    });

    it.each([
      ['an unknown service', { service: 'pigeon' }],
      ['an unknown field', { url: 'https://example.com' }],
      ['an unknown event', { events: { ...channelPresetEvents('custom', 'shared'), requestEvents: ['scan_failed'] } }],
      ['a level nobody has', { events: { ...channelPresetEvents('custom', 'shared'), levels: { scanning: 'loud' } } }],
      ['what readers achieve', { events: { ...channelPresetEvents('custom', 'shared'), levels: { achievements: 'all' } } }],
      ['new books of no library', { events: { ...channelPresetEvents('custom', 'shared'), newBooks: [] } }],
      ['no name', { name: '   ' }],
      ['no events', { events: undefined }],
    ])('refuses %s', async (_, change) => {
      expect((await call(admin, 'POST', BASE, { ...ntfyChannel(), ...change })).statusCode).toBe(400);
    });

    it.each([
      { hideDetails: null },
      { openToReaders: null },
      { readerConfig: null },
      { readerConfig: [] },
      { locale: null },
      { status: null },
      { name: null },
      { events: null },
      { events: [] },
      { webhook: null },
      { webhook: [] },
      { webhook: { url: null } },
      { webhook: { signingSecret: null } },
      { webhook: { headers: null } },
      { webhook: { headers: [null] } },
      { webhook: { headers: [[]] } },
      { ntfy: null },
      { ntfy: { server: null } },
      { ntfy: { topic: null } },
    ])('refuses %j in a change, and stores nothing of it', async (change) => {
      const channel = await create('ntfy' in change || 'readerConfig' in change ? ntfyChannel() : webhook());
      const response = await call(admin, 'PATCH', `${BASE}/${channel.id}`, change);
      expect(response.statusCode, response.body).toBe(400);
      expect(await listed(channel.id)).toEqual(channel);
    });

    it.each([
      ['the same settings', { ntfy: { topic: 'books' } }],
      ['another name', { name: 'Renamed' }],
      ['nothing new', {}],
    ])('forgets that a server took no pictures when it is saved with %s, and starts nothing by it', async (_what, change) => {
      const channel = await create(ntfyChannel());
      const row = async () => (await ctx.db.select().from(schema.notificationChannels).where(eq(schema.notificationChannels.id, channel.id)))[0];
      const before = await row();
      await ctx.db
        .update(schema.notificationChannels)
        .set({ config: { ...(before.config as object), pictures: false }, status: 'paused', pauseReason: 'unauthorized', pausedAt: new Date() })
        .where(eq(schema.notificationChannels.id, channel.id));

      const saved = await call(admin, 'PATCH', `${BASE}/${channel.id}`, change);
      expect(saved.json()).toMatchObject({ status: 'paused', pauseReason: 'unauthorized' });
      expect(await row()).toMatchObject({ config: before.config, secretsEnc: before.secretsEnc });
      expect((await row()).config).not.toHaveProperty('pictures');
    });

    it('takes ten tests a minute from one person, and still those of another', async () => {
      const draft = { service: 'ntfy', ntfy: ntfyChannel().ntfy };
      const statuses: number[] = [];
      for (let index = 0; index < 11; index += 1) statuses.push((await call(otherAdmin, 'POST', `${BASE}/test`, draft)).statusCode);
      expect(statuses).toEqual([...Array<number>(10).fill(200), 429]);

      const refused = (await call(otherAdmin, 'POST', `${BASE}/test`, draft)).json();
      expect(refused).toMatchObject({ errorCode: 'TEST_LIMIT_REACHED', errorMeta: { limit: 10 }, retryAfterSeconds: expect.any(Number) });
      expect(ntfy.requests).toHaveLength(10);
      expect((await call(admin, 'POST', `${BASE}/test`, draft)).statusCode).toBe(200);
    });
  });

  describe('an event', () => {
    it('reaches every channel that wants it, with a link, a valid signature and nothing a bell has', async () => {
      await create(webhook());
      await create(ntfyChannel({ locale: 'de' }));
      await create(
        ntfyChannel({ name: 'Problems', ntfy: { server: ntfy.url, topic: 'problems' }, events: channelPresetEvents('problems', 'shared') }),
      );
      const { id, title } = await requestBook();

      await vi.waitFor(() => expect([hook.requests.length, ntfy.requests.length]).toEqual([1, 1]), { timeout: 10_000 });
      expect(signatureIsValid(hook.requests[0])).toBe(true);
      const url = `${APP_URL}/requests/${id}?tab=all`;
      expect(JSON.parse(hook.requests[0].body.toString())).toEqual({
        type: 'book_request.submitted',
        timestamp: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/),
        data: {
          request: { id, status: 'pending', formats: ['ebook'] },
          book: { title, author: 'Fixture Author' },
          requestedBy: expect.any(String),
          url,
        },
      });
      const push = JSON.parse(ntfy.requests[0].body.toString()) as { topic: string; click: string; title: string; message: string };
      expect(push).toMatchObject({ topic: 'books', click: url });
      expect(`${push.title} ${push.message}`).toContain(title);

      await settled();
      const page = await log();
      expect(page.counts).toEqual({ all: 2, problems: 0, waiting: 0 });
      expect(page.items.every((item) => item.status === 'delivered' && item.event === NotificationType.BookRequestSubmitted)).toBe(true);
    });

    it('says nothing of the book or the reader when details are hidden, not even in the log', async () => {
      const channel = await create(ntfyChannel({ hideDetails: true }));
      const { title } = await requestBook();
      await vi.waitFor(() => expect(ntfy.requests).toHaveLength(1), { timeout: 10_000 });

      expect(ntfy.requests[0].body.toString()).not.toContain(title);
      expect(ntfy.requests[0].body.toString()).not.toContain('Fixture Author');
      const page = await log(`?channelId=${channel.id}`);
      expect(page.items[0].facts[0]).not.toHaveProperty('book');
      expect(page.items[0].facts[0]).not.toHaveProperty('requestedBy');
    });

    it('keeps the book and the reader out of the log also when they are hidden later, and never shows where a cover is', async () => {
      const channel = await create(ntfyChannel({ events: channelPresetEvents('problems', 'shared') }));
      const cover = 'https://covers.example.com/dune-4711.jpg';
      await ctx.db.insert(schema.notificationDeliveries).values({
        channelId: channel.id,
        event: NotificationType.BookRequestAvailable,
        facts: [
          {
            request: { id: 7, status: 'available', formats: ['ebook'] },
            book: { title: 'Dune' },
            requestedBy: 'Maya',
            cover: { bookId: 5, url: cover },
          },
        ],
        status: 'delivered',
        dueAt: new Date(),
        finishedAt: new Date(),
      });
      const facts = async () => (await log(`?channelId=${channel.id}`)).items[0].facts[0];
      expect(await facts()).toEqual({ request: { id: 7, status: 'available', formats: ['ebook'] }, book: { title: 'Dune' }, requestedBy: 'Maya' });

      await call(admin, 'PATCH', `${BASE}/${channel.id}`, { hideDetails: true });
      expect(await facts()).toEqual({ request: { id: 7, status: 'available', formats: ['ebook'] } });
      expect(answers.join()).not.toContain('dune-4711');
    });

    it('is held to go out with others of its kind, which is told apart from waiting for a service that fails', async () => {
      const channel = await create(ntfyChannel());
      await requestBook();
      await vi.waitFor(async () => expect((await listed(channel.id)).lastDelivery?.status).toBe('delivered'), { timeout: 10_000 });
      await requestBook();
      await settled();

      const { lastDelivery, waitingCount } = await listed(channel.id);
      expect({ lastDelivery, waitingCount }).toMatchObject({ lastDelivery: { status: 'waiting', held: true, tries: 0 }, waitingCount: 1 });
      expect(new Date(lastDelivery?.nextAttemptAt ?? 0).getTime()).toBeGreaterThan(Date.now() + 9 * 60_000);
      expect((await log()).items.map((item) => item.held)).toEqual([true, false]);

      await ctx.db
        .update(schema.notificationChannels)
        .set({ failingSince: new Date(), nextAttemptAt: new Date(Date.now() + 60_000) })
        .where(eq(schema.notificationChannels.id, channel.id));
      expect((await listed(channel.id)).lastDelivery).toMatchObject({ status: 'waiting', held: false });
    });

    it('is found in the log page by page, whatever arrives meanwhile', async () => {
      const channel = await create(ntfyChannel());
      const other = await create(ntfyChannel({ name: 'Other' }));
      const message = (channelId: number, second: number) => {
        const createdAt = new Date(Date.UTC(2026, 10, 1, 8, 0, second));
        return {
          channelId,
          event: NotificationType.ScanFailed,
          facts: [{}],
          status: 'delivered',
          dueAt: createdAt,
          createdAt,
          finishedAt: createdAt,
        } as const;
      };
      await ctx.db.insert(schema.notificationDeliveries).values([1, 2, 3, 4, 5].map((second) => message(channel.id, second)));
      await ctx.db.insert(schema.notificationDeliveries).values(message(other.id, 3));

      const query = `?filter=all&channelId=${channel.id}&limit=2`;
      const seen: string[] = [];
      let page = await log(query);
      for (let second = 10; page.nextCursor !== null; second += 1) {
        seen.push(...page.items.map((item) => item.createdAt.slice(17, 19)));
        await ctx.db.insert(schema.notificationDeliveries).values(message(channel.id, second));
        page = await log(`${query}&cursor=${page.nextCursor}`);
      }
      seen.push(...page.items.map((item) => item.createdAt.slice(17, 19)));
      expect(seen).toEqual(['05', '04', '03', '02', '01']);
      expect(page).toMatchObject({ total: 7, counts: { all: 7 } });
    });

    it.each(['cursor=nonsense', `cursor=${Buffer.from("1764576000000.' or true--").toString('base64url')}`, 'cursor=', 'offset=20', 'limit=101'])(
      'refuses a page asked for with %s',
      async (query) => {
        expect((await call(admin, 'GET', `${BASE}/deliveries?${query}`)).statusCode).toBe(400);
      },
    );

    it('waits and is tried again while the service is down, and is sent at once with "Resend"', async () => {
      hook.answers.splice(0, 1, respond(503), respond(200));
      const channel = await create(webhook());
      await requestBook();
      await vi.waitFor(async () => expect((await listed(channel.id)).failingSince).not.toBeNull(), { timeout: 10_000 });

      const failing = await listed(channel.id);
      expect(failing).toMatchObject({
        status: 'active',
        waitingCount: 1,
        lastFailure: { responseStatus: 503, errorCode: 'server_error' },
        lastDelivery: { status: 'waiting', held: false, responseStatus: 503, errorCode: 'server_error' },
      });
      expect(new Date(failing.nextAttemptAt ?? 0).getTime()).toBeGreaterThan(Date.now());
      const [waiting] = (await log('?filter=waiting')).items;
      expect(waiting.nextAttemptAt).toBe(failing.nextAttemptAt);

      expect((await call(admin, 'POST', `${BASE}/deliveries/${waiting.id}/resend`)).statusCode).toBe(200);
      await vi.waitFor(() => expect(hook.requests).toHaveLength(2), { timeout: 10_000 });
      await vi.waitFor(async () => expect(await listed(channel.id)).toMatchObject({ failingSince: null, lastFailure: null, waitingCount: 0 }), {
        timeout: 10_000,
      });
      expect(hook.requests[1].headers['webhook-id']).toBe(hook.requests[0].headers['webhook-id']);
    });

    it('pauses a channel whose service is gone, tells the admins, and runs again after a test', async () => {
      hook.answers.splice(0, 1, respond(410), respond(200));
      const channel = await create(webhook());
      await requestBook();
      await vi.waitFor(async () => expect((await listed(channel.id)).status).toBe('paused'), { timeout: 10_000 });
      expect(await listed(channel.id)).toMatchObject({ pauseReason: 'gone', undeliveredCount: 1 });

      const [failed] = (await log('?filter=problems')).items;
      const refused = await call(admin, 'POST', `${BASE}/deliveries/${failed.id}/resend`);
      expect(refused.statusCode).toBe(409);
      expect(refused.json()).toMatchObject({ errorCode: 'CHANNEL_NOT_ACTIVE' });

      const notice = async (userId: number) =>
        ctx.db
          .select()
          .from(schema.notifications)
          .where(and(eq(schema.notifications.userId, userId), eq(schema.notifications.type, NotificationType.NotificationChannelPaused)));
      await vi.waitFor(async () => expect(await notice(admin.userId)).toHaveLength(1));
      expect((await notice(admin.userId))[0].meta).toEqual({
        channelId: channel.id,
        channelName: 'Automation',
        service: 'webhook',
        shared: true,
        code: 'gone',
      });
      expect(await notice(reader.userId)).toEqual([]);

      const changed = await call(admin, 'POST', `${BASE}/test`, {
        channelId: channel.id,
        service: 'webhook',
        webhook: { url: `${hook.url}/other`, signingSecret: SECRETS.signingSecret, headers: [] },
      });
      expect(changed.json()).toMatchObject({ ok: true, restarted: false });
      expect((await listed(channel.id)).status).toBe('paused');

      const asSaved = await call(admin, 'POST', `${BASE}/test`, { channelId: channel.id, service: 'webhook' });
      expect(asSaved.json()).toMatchObject({ ok: true, restarted: true });
      expect(await listed(channel.id)).toMatchObject({ status: 'active', pauseReason: null, pausedAt: null });

      const resent = await call(admin, 'POST', `${BASE}/deliveries/${failed.id}/resend`);
      expect(resent.json()).toMatchObject({ status: 'waiting', channelId: channel.id });
      expect((resent.json() as { id: string }).id).not.toBe(failed.id);
      await vi.waitFor(() =>
        expect(hook.requests.map(({ body }) => (JSON.parse(body.toString()) as { type: string }).type).at(-1)).toBe('book_request.submitted'),
      );
    });

    it('starts a paused channel when it gets another address, and none that was switched off', async () => {
      const channel = await create(ntfyChannel());
      await ctx.db
        .update(schema.notificationChannels)
        .set({ status: 'paused', pauseReason: 'unauthorized', pausedAt: new Date() })
        .where(eq(schema.notificationChannels.id, channel.id));
      expect((await call(admin, 'PATCH', `${BASE}/${channel.id}`, { name: 'Renamed' })).json()).toMatchObject({ status: 'paused' });
      expect((await call(admin, 'PATCH', `${BASE}/${channel.id}`, { ntfy: { token: 'tk_new' } })).json()).toMatchObject({
        status: 'active',
        pauseReason: null,
      });
      expect((await call(admin, 'PATCH', `${BASE}/${channel.id}`, { status: 'off' })).json()).toMatchObject({ status: 'off' });
      expect((await call(admin, 'PATCH', `${BASE}/${channel.id}`, { ntfy: { token: null } })).json()).toMatchObject({ status: 'off' });

      await requestBook();
      await settled();
      expect(ntfy.requests).toEqual([]);
    });

    it('does not disturb the bell, and reaches a channel also when the bell is off', async () => {
      const permissions = [Permission.BookRequestAccess, Permission.ManageBookRequests, Permission.NotificationAccess];
      const approver = await createUserAndLogin(ctx, { permissions });
      const quiet = await createUserAndLogin(ctx, { permissions });
      await ctx.db
        .update(schema.users)
        .set({ settings: { notificationPreferences: { bookRequests: 'off' } } as never })
        .where(eq(schema.users.id, quiet.userId));
      await create(ntfyChannel());
      const { id, title } = await requestBook();

      const bell = (await call(approver, 'GET', '/notifications?limit=20&offset=0')).json() as NotificationPage;
      expect(bell.items).toEqual([
        {
          id: expect.any(Number),
          type: 'book_request_submitted',
          title: 'New book request',
          message: expect.stringContaining(title),
          actionUrl: `/requests/${id}?tab=all`,
          meta: { requestId: id, bookTitle: title, requesterName: expect.any(String) },
          read: false,
          count: 1,
          createdAt: expect.any(String),
          updatedAt: expect.any(String),
        },
      ]);
      expect((await call(quiet, 'GET', '/notifications')).json()).toMatchObject({ items: [], total: 0 });
      await vi.waitFor(() => expect(ntfy.requests).toHaveLength(1), { timeout: 10_000 });
    });
  });

  it('lets the bell and the request go on while somebody holds a channel, and queues the message afterwards', async () => {
    const approver = await createUserAndLogin(ctx, {
      permissions: [Permission.BookRequestAccess, Permission.ManageBookRequests, Permission.NotificationAccess],
    });
    const channel = await create(ntfyChannel());
    await ctx.db.transaction(async (tx) => {
      await tx.select().from(schema.notificationChannels).where(eq(schema.notificationChannels.id, channel.id)).for('update');
      const askedAt = performance.now();
      const { id } = await requestBook();
      const bell = (await call(approver, 'GET', '/notifications?limit=20&offset=0')).json() as NotificationPage;
      expect(bell.items).toEqual([expect.objectContaining({ actionUrl: `/requests/${id}?tab=all` })]);
      expect(performance.now() - askedAt).toBeLessThan(1_500);
      expect(await ctx.db.select().from(schema.notificationDeliveries)).toEqual([]);
    });

    await vi.waitFor(() => expect(ntfy.requests).toHaveLength(1), { timeout: 10_000 });
    await settled();
    expect((await log()).counts).toEqual({ all: 1, problems: 0, waiting: 0 });
  });

  it('writes down who changed what, and no secret anywhere', async () => {
    const channel = await create(ntfyChannel({ openToReaders: true, readerConfig: { server: 'https://push.example.com' } }));
    await call(admin, 'PATCH', `${BASE}/${channel.id}`, { openToReaders: false, ntfy: { token: SECRETS.token } });
    expect((await call(admin, 'DELETE', `${BASE}/${channel.id}`)).statusCode).toBe(204);
    expect((await call(admin, 'DELETE', `${BASE}/${channel.id}`)).statusCode).toBe(404);

    const entries = () =>
      ctx.db
        .select()
        .from(schema.auditLog)
        .where(and(like(schema.auditLog.action, 'notification_channel.%'), eq(schema.auditLog.resourceId, channel.id)));
    await vi.waitFor(async () => {
      expect((await entries()).map(({ action }) => action).sort()).toEqual(
        [
          AuditAction.NotificationChannelCreate,
          AuditAction.NotificationChannelOpenToReaders,
          AuditAction.NotificationChannelUpdate,
          AuditAction.NotificationChannelCloseToReaders,
          AuditAction.NotificationChannelDelete,
        ].sort(),
      );
    });
    const everything = JSON.stringify([await ctx.db.select().from(schema.auditLog), answers]);
    for (const secret of Object.values(SECRETS)) expect(everything).not.toContain(secret);
  });
});
