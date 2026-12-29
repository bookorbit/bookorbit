import { randomUUID } from 'crypto';
import { and, asc, eq, ne } from 'drizzle-orm';
import {
  CHANNEL_LIMITS,
  NotificationType,
  Permission,
  channelPresetEvents,
  type DeviceKey,
  type PersonalChannel,
  type PersonalChannelList,
} from '@bookorbit/types';

import * as schema from '../src/db/schema';
import { AuthSessionService } from '../src/modules/auth/auth-session.service';
import { AuthService } from '../src/modules/auth/auth.service';
import { AuthenticationPolicyService } from '../src/common/services/authentication-policy.service';
import { OidcCleanupService } from '../src/modules/auth/oidc/oidc-cleanup.service';
import { OidcSessionRepository } from '../src/modules/auth/oidc/oidc-session.repository';
import { WebPushAdapter } from '../src/modules/notification/channels/adapters/web-push.adapter';
import { ChannelDispatcher } from '../src/modules/notification/channels/channel-dispatcher.service';
import { ChannelHttp } from '../src/modules/notification/channels/channel-http';
import { ChannelTestLimiter } from '../src/modules/notification/channels/channel-test-limiter';
import { ChannelWorker } from '../src/modules/notification/channels/channel-worker.service';
import { startBrowser } from '../src/modules/notification/channels/testing/browser';
import { respond, startReceiver, type Receiver } from '../src/modules/notification/channels/testing/receiver';
import { NotificationChannelRepository } from '../src/modules/notification/channels/notification-channel.repository';
import { NotificationCleanupJob } from '../src/modules/notification/notification-cleanup.job';
import { NotificationService } from '../src/modules/notification/notification.service';
import { CleanupService } from '../src/modules/seed/cleanup.service';
import {
  authHeader,
  closeAuthorizationMatrixE2EContext,
  createAuthorizationMatrixE2EContext,
  createUserAndLogin,
  type AuthorizationMatrixE2EContext,
  type TestUserSession,
} from './e2e/authorization-matrix/authorization-matrix-harness';

const MINE = '/notification-channels/mine';
const DEVICE = `${MINE}/device`;
const READER = [Permission.NotificationAccess, Permission.BookRequestAccess];
const FIREFOX = 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0';
const EVENTS = channelPresetEvents('requests_and_problems', 'personal');
const DAY_MS = 24 * 60 * 60 * 1000;
/** What `JWT_REFRESH_EXPIRES_IN` is without a setting. */
const SIGN_IN_DAYS = 7;

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
type Reader = Pick<TestUserSession, 'userId' | 'username' | 'password'>;

/** "Alerts on this device": which sign-in a browser belongs to, through everything that can happen to either. */
describe('Alerts in a browser (e2e)', { timeout: 60_000 }, () => {
  let ctx!: AuthorizationMatrixE2EContext;
  let maya!: TestUserSession;
  let tom!: TestUserSession;
  let pushService!: Receiver;
  let serverKey!: string;
  /** Every answer so far: no address of a browser may be in any of them. */
  const answers: string[] = [];
  const previousUrl = process.env.APP_URL;

  beforeAll(async () => {
    process.env.APP_URL = 'https://books.example.com';
    ctx = await createAuthorizationMatrixE2EContext();
    await ctx.db.delete(schema.notificationChannels);
    maya = await createUserAndLogin(ctx, { permissions: READER });
    tom = await createUserAndLogin(ctx, { permissions: READER });
    serverKey = ((await call(maya.accessToken, 'GET', `${MINE}/device-key`)).json() as DeviceKey).publicKey;
  }, 240_000);

  afterAll(async () => {
    await ctx.db.delete(schema.notificationChannels);
    await closeAuthorizationMatrixE2EContext(ctx);
    if (previousUrl === undefined) delete process.env.APP_URL;
    else process.env.APP_URL = previousUrl;
  });

  beforeEach(async () => {
    vi.spyOn(ctx.app.get(ChannelTestLimiter), 'take').mockReturnValue(null);
    pushService = await startReceiver(respond(201));
    const http = ctx.app.get(ChannelHttp);
    const request = http.request.bind(http);
    vi.spyOn(http, 'request').mockImplementation((url, init) =>
      request(`${pushService.url}${new URL(url).pathname}`, { ...init, allowPrivate: true }),
    );
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await settled();
    await ctx.db.delete(schema.notificationChannels);
    await ctx.db.delete(schema.notifications);
    await pushService.close();
  });

  async function settled(): Promise<void> {
    await ctx.app.get(ChannelDispatcher).idle();
    await ctx.app.get(ChannelWorker).idle();
  }

  async function call(token: string, method: Method, url: string, payload?: unknown, headers: Record<string, string> = {}) {
    const response = await ctx.app.inject({
      method,
      url: `/api/v1${url}`,
      headers: { ...authHeader(token), 'user-agent': FIREFOX, ...headers },
      ...(payload === undefined ? {} : { payload: payload as object }),
    });
    answers.push(response.body);
    return response;
  }

  /** The cookies of each sign-in, which are what refreshes and ends it. */
  const cookies = new Map<string, string>();

  async function signIn({ username, password }: Reader, extra: object = {}): Promise<string> {
    return signedIn(await ctx.app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username, password, ...extra } }));
  }
  function signedIn(response: Awaited<ReturnType<typeof ctx.app.inject>>): string {
    expect(response.statusCode, response.body).toBe(200);
    const { accessToken } = response.json() as { accessToken: string };
    cookies.set(accessToken, response.cookies.map(({ name, value }) => `${name}=${value}`).join('; '));
    return accessToken;
  }
  const withCookies = (token: string, url: string) =>
    ctx.app.inject({ method: 'POST', url: `/api/v1${url}`, headers: { cookie: cookies.get(token) }, payload: {} });
  async function signOut(token: string): Promise<void> {
    expect((await withCookies(token, '/auth/logout')).statusCode).toBe(200);
  }

  /** A browser with its own subscription, and what it does for whoever is signed in to it. */
  function browser() {
    const { keys, read } = startBrowser();
    const device = {
      endpoint: '',
      subscribe: () => (device.endpoint = `https://push.example.com/send/${randomUUID()}`),
      report: (overrides: object = {}) => ({ endpoint: device.endpoint, keys, serverKey, ...overrides }),
      async turnOn(token: string, overrides: object = {}): Promise<PersonalChannel> {
        const response = await call(token, 'PUT', DEVICE, device.report({ events: EVENTS, ...overrides }));
        expect(response.statusCode, response.body).toBe(200);
        return response.json() as PersonalChannel;
      },
      start: (token: string, channelId: number, overrides: object = {}) => call(token, 'PUT', DEVICE, device.report({ channelId, ...overrides })),
      /** What reached this browser, oldest first. */
      shown: () =>
        pushService.requests
          .filter(({ path }) => device.endpoint.endsWith(path))
          .map(({ body }) => (JSON.parse(read(body)) as { title: string }).title),
    };
    device.subscribe();
    return device;
  }

  const list = async (token: string) => ((await call(token, 'GET', MINE)).json() as PersonalChannelList).channels;
  const stored = ({ userId }: Reader) =>
    ctx.db
      .select()
      .from(schema.notificationChannels)
      .where(eq(schema.notificationChannels.userId, userId))
      .orderBy(asc(schema.notificationChannels.id));

  async function happens(title: string, ...readers: Reader[]): Promise<void> {
    // One that was just sent would have this wait for ten minutes, to be sent together with more.
    await ctx.db.delete(schema.notificationDeliveries).where(ne(schema.notificationDeliveries.status, 'waiting'));
    await ctx.app.get(NotificationService).notify({
      type: NotificationType.BookRequestApproved,
      title: 'Approved',
      actionUrl: '/requests',
      scope: { kind: 'users', userIds: readers.map(({ userId }) => userId) },
      facts: { request: { id: 7, status: 'approved', formats: ['ebook'] }, book: { title } },
    });
    await settled();
  }

  const pausedNotices = ({ userId }: Reader) =>
    ctx.db
      .select()
      .from(schema.notifications)
      .where(and(eq(schema.notifications.userId, userId), eq(schema.notifications.type, NotificationType.NotificationChannelPaused)));

  const signedOut = { status: 'paused', pauseReason: 'signed_out' };

  const daysAgo = (days: number) => new Date(Date.now() - days * DAY_MS);

  /** As if BookOrbit had last been opened that many days ago in every browser of this reader. */
  async function notOpenedFor(days: number, { userId }: Pick<Reader, 'userId'>): Promise<void> {
    const createdAt = daysAgo(days + 1);
    const expiresAt = daysAgo(days - SIGN_IN_DAYS);
    await ctx.db.update(schema.authSessions).set({ createdAt, expiresAt }).where(eq(schema.authSessions.userId, userId));
    await ctx.db.update(schema.refreshTokens).set({ createdAt, expiresAt }).where(eq(schema.refreshTokens.userId, userId));
    await ctx.db.update(schema.oidcSessions).set({ createdAt, expiresAt }).where(eq(schema.oidcSessions.userId, userId));
  }

  const sessionsOf = async ({ userId }: Pick<Reader, 'userId'>) =>
    (await ctx.db.select().from(schema.authSessions).where(eq(schema.authSessions.userId, userId)).orderBy(asc(schema.authSessions.id))).map(
      ({ id }) => id,
    );

  /** What became of the last message of a channel. */
  const lastMessage = async (channelId: number) =>
    (
      await ctx.db
        .select({ status: schema.notificationDeliveries.status, errorCode: schema.notificationDeliveries.errorCode })
        .from(schema.notificationDeliveries)
        .where(eq(schema.notificationDeliveries.channelId, channelId))
        .orderBy(asc(schema.notificationDeliveries.createdAt))
    ).at(-1);

  describe('turning it on', () => {
    it('makes a channel named after the browser, which gets a message only it can read', async () => {
      const firefox = browser();
      const channel = await firefox.turnOn(maya.accessToken);
      expect(channel).toMatchObject({
        service: 'web_push',
        name: 'Firefox (Linux)',
        status: 'active',
        events: EVENTS,
        web_push: { thisDevice: true, installed: false, mobile: false },
      });

      await happens('Dune', maya);
      expect(firefox.shown()).toEqual([expect.stringContaining('Dune')]);
      expect(await list(maya.accessToken)).toMatchObject([{ id: channel.id, lastDelivery: { status: 'delivered' }, web_push: { thisDevice: true } }]);
    });

    it('tells the devices of one reader apart', async () => {
      const [laptop, phone] = [browser(), browser()];
      const onPhone = await signIn(maya);
      const first = await laptop.turnOn(maya.accessToken);
      const second = await phone.turnOn(onPhone, { installed: true, mobile: true });

      const here = async (token: string) => (await list(token)).filter((channel) => channel.web_push?.thisDevice).map(({ id }) => id);
      expect(await here(maya.accessToken)).toEqual([first.id]);
      expect(await here(onPhone)).toEqual([second.id]);
      expect(await here(await signIn(maya))).toEqual([]);

      await happens('Dune', maya);
      expect([laptop.shown().length, phone.shown().length]).toEqual([1, 1]);
    });

    it('makes one channel, however often and at once it is asked for', async () => {
      const firefox = browser();
      const answered = await Promise.all(Array.from({ length: 8 }, () => firefox.turnOn(maya.accessToken)));
      expect(new Set(answered.map(({ id }) => id)).size).toBe(1);
      firefox.subscribe();
      expect((await firefox.turnOn(maya.accessToken)).id).toBe(answered[0].id);
      expect(await stored(maya)).toHaveLength(1);
    });

    it('counts for the twenty channels of a reader', async () => {
      const values = Array.from({ length: CHANNEL_LIMITS.perReader }, (_, index) => ({
        userId: maya.userId,
        service: 'ntfy' as const,
        name: `Topic ${index}`,
        events: EVENTS,
      }));
      await ctx.db.insert(schema.notificationChannels).values(values);
      const response = await call(maya.accessToken, 'PUT', DEVICE, browser().report({ events: EVENTS }));
      expect({ status: response.statusCode, ...response.json() }).toMatchObject({ status: 409, errorCode: 'CHANNEL_LIMIT_REACHED' });
    });

    it('is only for a browser, so an app that is signed in can neither turn it on nor end up with a dead channel', async () => {
      const inApp = await signIn(maya, { clientKind: 'native' });
      for (const [method, url, payload] of [
        ['GET', `${MINE}/device-key`, undefined],
        ['PUT', DEVICE, browser().report({ events: EVENTS })],
      ] as const) {
        expect((await call(inApp, method, url, payload)).statusCode).toBe(403);
      }
      expect(await stored(maya)).toEqual([]);

      // It can still see and switch the channels of its reader.
      const { id } = await browser().turnOn(maya.accessToken);
      expect(await list(inApp)).toMatchObject([{ id, status: 'active', web_push: { thisDevice: false } }]);
      expect((await call(inApp, 'PATCH', `${MINE}/${id}`, { status: 'off' })).json()).toMatchObject({ status: 'off' });
    });

    it.each([
      ['an address of the home network', { endpoint: 'https://192.168.1.20/send' }, 'ADDRESS_NOT_PUBLIC'],
      ['this machine', { endpoint: 'https://localhost/send' }, 'ADDRESS_NOT_PUBLIC'],
      ['an address without https', { endpoint: 'http://push.example.com/send' }, 'CHANNEL_INVALID'],
      ['the key of another server', { serverKey: `B${'A'.repeat(86)}` }, 'DEVICE_ADDRESS_OUTDATED'],
      ['a key that is no point', { keys: { p256dh: `B${'A'.repeat(86)}`, auth: 'A'.repeat(22) } }, 'CHANNEL_INVALID'],
      ['a short key', { keys: { p256dh: 'BAAA', auth: 'A'.repeat(22) } }, undefined],
      ['an endless address', { endpoint: `https://push.example.com/${'a'.repeat(3000)}` }, undefined],
      ['a field nobody knows', { name: 'Mine' }, undefined],
      ['no address', { endpoint: undefined }, undefined],
    ])('refuses %s, also from somebody who manages the server', async (_, overrides, errorCode) => {
      const admin = await createUserAndLogin(ctx, { permissions: [...READER, Permission.ManageAppSettings] });
      const response = await call(admin.accessToken, 'PUT', DEVICE, browser().report({ events: EVENTS, ...overrides }));
      expect(response.statusCode).toBeGreaterThanOrEqual(400);
      expect(response.statusCode).toBeLessThan(500);
      expect((response.json() as { errorCode?: string }).errorCode).toBe(errorCode);
      expect(await stored(admin)).toEqual([]);
    });

    it('cannot be made, tested or shared like the other services', async () => {
      const admin = await createUserAndLogin(ctx, { permissions: [...READER, Permission.ManageAppSettings] });
      const request = { service: 'web_push', name: 'By hand', events: EVENTS };
      for (const [url, payload] of [
        [MINE, request],
        [`${MINE}/test`, { service: 'web_push' }],
        ['/notification-channels/shared', { ...request, events: channelPresetEvents('problems', 'shared') }],
      ] as const) {
        const response = await call(admin.accessToken, 'POST', url, payload);
        expect({ url, ...response.json() }).toMatchObject({ url, statusCode: 400, errorCode: 'SERVICE_UNAVAILABLE' });
      }
      const { services } = (await call(admin.accessToken, 'GET', MINE)).json() as PersonalChannelList;
      expect(services).not.toContain('web_push');
    });

    it('is refused where the server has no https address, and what was on waits', async () => {
      const firefox = browser();
      const { id } = await firefox.turnOn(maya.accessToken);
      vi.spyOn(ctx.app.get(WebPushAdapter), 'contact', 'get').mockReturnValue(null);

      expect((await call(maya.accessToken, 'GET', MINE)).json()).toMatchObject({ deviceAlerts: false });
      for (const response of [await call(maya.accessToken, 'GET', `${MINE}/device-key`), await firefox.start(maya.accessToken, id)]) {
        expect({ status: response.statusCode, ...response.json() }).toMatchObject({ status: 400, errorCode: 'DEVICE_ALERTS_UNAVAILABLE' });
      }
      await happens('Dune', maya);
      expect(await stored(maya)).toMatchObject([{ id, status: 'paused', pauseReason: 'no_https' }]);

      vi.spyOn(ctx.app.get(WebPushAdapter), 'contact', 'get').mockReturnValue('https://books.example.com');
      expect((await firefox.start(maya.accessToken, id)).json()).toMatchObject({ id, status: 'active' });
    });
  });

  describe('when BookOrbit starts in that browser', () => {
    it('writes nothing while everything is as it was', async () => {
      const firefox = browser();
      const { id } = await firefox.turnOn(maya.accessToken);
      const [before] = await stored(maya);
      expect((await firefox.start(maya.accessToken, id)).json()).toMatchObject({ id, status: 'active' });
      expect(await stored(maya)).toEqual([before]);
    });

    it('saves an address the browser has changed, and what the reader set stays', async () => {
      const firefox = browser();
      const { id } = await firefox.turnOn(maya.accessToken);
      await call(maya.accessToken, 'PATCH', `${MINE}/${id}`, { name: 'Kitchen', hideDetails: true });
      const old = firefox.endpoint;
      firefox.subscribe();

      expect((await firefox.start(maya.accessToken, id)).json()).toMatchObject({ id, name: 'Kitchen', hideDetails: true });
      await happens('Dune', maya);
      expect(firefox.shown()).toHaveLength(1);
      expect(pushService.requests.filter(({ path }) => old.endsWith(path))).toEqual([]);
    });

    it('leaves one off that its reader switched off, until they turn it on again there', async () => {
      const firefox = browser();
      const { id } = await firefox.turnOn(maya.accessToken);
      await call(maya.accessToken, 'PATCH', `${MINE}/${id}`, { status: 'off' });
      firefox.subscribe();
      expect((await firefox.start(maya.accessToken, id)).json()).toMatchObject({ status: 'off' });
      expect((await firefox.start(await signIn(maya), id)).json()).toMatchObject({ status: 'off' });
      expect(await firefox.turnOn(maya.accessToken)).toMatchObject({ id, status: 'active' });
    });

    it('does not bring back what its reader deleted, here or elsewhere, until they turn it on again', async () => {
      const firefox = browser();
      const { id } = await firefox.turnOn(maya.accessToken);
      await call(await signIn(maya), 'DELETE', `${MINE}/${id}`);
      expect((await firefox.start(maya.accessToken, id)).statusCode).toBe(404);
      expect(await stored(maya)).toEqual([]);
      expect((await firefox.turnOn(maya.accessToken, { channelId: id })).id).not.toBe(id);
    });

    it('may bring ten new addresses a minute, and the one it has as often as it likes', async () => {
      vi.mocked(ctx.app.get(ChannelTestLimiter).take).mockRestore();
      const reader = await createUserAndLogin(ctx, { permissions: READER });
      const firefox = browser();
      const { id } = await firefox.turnOn(reader.accessToken);
      const start = async () => (await firefox.start(reader.accessToken, id)).statusCode;
      for (let time = 1; time < CHANNEL_LIMITS.testsPerMinute; time++) {
        firefox.subscribe();
        expect(await start()).toBe(200);
      }
      const last = firefox.endpoint;
      firefox.subscribe();
      expect(await start()).toBe(429);
      firefox.endpoint = last;
      expect([await start(), await start()]).toEqual([200, 200]);
    });

    it('takes no channel of somebody else, whatever id it sends', async () => {
      const { id } = await browser().turnOn(maya.accessToken);
      expect((await browser().start(tom.accessToken, id)).statusCode).toBe(404);
      expect(await stored(tom)).toEqual([]);
      expect(await stored(maya)).toMatchObject([{ id, status: 'active' }]);
    });
  });

  describe('belongs to a sign-in', () => {
    const ends: Array<[string, (token: string, reader: Reader & { password: string }) => Promise<unknown>]> = [
      ['signed out', signOut],
      [
        'ended from another device',
        async (_, reader) => {
          const [first] = await sessionsOf(reader);
          expect((await call(await signIn(reader), 'DELETE', `/auth/sessions/${first}`)).statusCode).toBe(204);
        },
      ],
      ['ended with all others', (_, { userId }) => ctx.app.get(AuthService).revokeAllUserSessions(userId)],
      [
        'over by a new password',
        async (_, reader) => {
          const payload = { currentPassword: reader.password, newPassword: 'AnotherOne123' };
          expect((await call(await signIn(reader), 'POST', '/auth/change-password', payload)).statusCode).toBeLessThan(300);
          reader.password = payload.newPassword;
        },
      ],
      ['not used for 90 days', (_, reader) => notOpenedFor(90, reader)],
      ['deleted with all others', (_, { userId }) => ctx.db.delete(schema.authSessions).where(eq(schema.authSessions.userId, userId))],
    ];
    const times: Array<[string, number]> = [
      ['', 0],
      [', also when it had run out before', 30],
    ];

    describe.each(times)('and ends with it%s', (_when, unusedDays) => {
      it.each(ends)('sends nothing once that is %s, says nothing in the bell, and goes on when the reader is back', async (_, end) => {
        const reader = await createUserAndLogin(ctx, { permissions: READER });
        await ctx.db.delete(schema.authSessions).where(eq(schema.authSessions.userId, reader.userId));
        const firefox = browser();
        const token = await signIn(reader);
        const { id } = await firefox.turnOn(token);
        await notOpenedFor(unusedDays, reader);
        await end(token, reader);

        await happens('Dune', reader);
        expect(firefox.shown()).toEqual([]);
        expect(await stored(reader)).toMatchObject([{ id, ...signedOut }]);
        expect(await lastMessage(id)).toEqual({ status: 'dropped', errorCode: 'signed_out' });
        expect(await pausedNotices(reader)).toEqual([]);

        const again = await signIn(reader);
        expect(await list(again)).toMatchObject([{ id, ...signedOut, web_push: { thisDevice: false } }]);
        expect((await firefox.start(again, id)).json()).toMatchObject({ id, status: 'active', web_push: { thisDevice: true } });
        await happens('Emma', reader);
        expect(firefox.shown()).toEqual([expect.stringContaining('Emma')]);
      });

      it('sends nothing for an account that is switched off', async () => {
        const reader = await createUserAndLogin(ctx, { permissions: READER });
        const firefox = browser();
        await firefox.turnOn(reader.accessToken);
        await notOpenedFor(unusedDays, reader);
        await ctx.db.update(schema.users).set({ active: false }).where(eq(schema.users.id, reader.userId));
        await happens('Dune', reader);
        expect(firefox.shown()).toEqual([]);
        expect((await call(reader.accessToken, 'GET', `${MINE}/device-key`)).statusCode).toBe(401);
      });

      it('sends nothing once the way it came about is no longer allowed', async () => {
        const reader = await createUserAndLogin(ctx, { permissions: READER });
        const firefox = browser();
        const { id } = await firefox.turnOn(reader.accessToken);
        await notOpenedFor(unusedDays, reader);
        const policy = vi.spyOn(ctx.app.get(AuthenticationPolicyService), 'isPasswordLoginEnabled').mockReturnValue(false);
        await happens('Dune', reader);
        policy.mockRestore();
        expect(firefox.shown()).toEqual([]);
        expect(await stored(reader)).toMatchObject([{ id, ...signedOut }]);
      });

      it.each([['one sign-in', { sid: 'sid-1' }] as const, ['a person', { subject: 'subject-1' }] as const])(
        'sends nothing once the provider has ended %s',
        async (_, selector) => {
          const reader = await createUserAndLogin(ctx, { permissions: READER });
          const firefox = browser();
          const issuer = `https://${randomUUID()}.example`;
          const issued = await ctx.app
            .get(AuthSessionService)
            .issue(reader.userId, 1, 'oidc', { clientKind: 'web' }, { oidcSubject: 'subject-1', oidcIssuer: issuer, oidcSessionId: 'sid-1' });
          const { id } = await firefox.turnOn(issued.accessToken);
          await notOpenedFor(unusedDays, reader);
          // The nightly clean-up must leave the provider a way to end it.
          await ctx.app.get(OidcCleanupService).runCleanup();
          await ctx.app.get(CleanupService).cleanup();

          await happens('Dune', reader);
          expect(firefox.shown()).toHaveLength(1);
          expect(await ctx.app.get(OidcSessionRepository).revokeProviderSessions(issuer, selector)).toBe(1);
          await happens('Emma', reader);
          expect(firefox.shown()).toHaveLength(1);
          expect(await stored(reader)).toMatchObject([{ id, ...signedOut }]);
        },
      );

      it('sends nothing once a magic link is withdrawn', async () => {
        const reader = await createUserAndLogin(ctx, { permissions: READER });
        const firefox = browser();
        const { id } = await firefox.turnOn(reader.accessToken);
        await ctx.db.update(schema.users).set({ provisioningMethod: 'shared' }).where(eq(schema.users.id, reader.userId));
        const link = { userId: reader.userId, label: 'Reading room', rawToken: randomUUID(), tokenHash: randomUUID() };
        await ctx.db.insert(schema.magicAccessTokens).values(link);
        await notOpenedFor(unusedDays, reader);
        await happens('Dune', reader);
        expect(firefox.shown()).toHaveLength(1);

        await ctx.db.update(schema.magicAccessTokens).set({ revokedAt: new Date() }).where(eq(schema.magicAccessTokens.userId, reader.userId));
        await happens('Emma', reader);
        expect(firefox.shown()).toHaveLength(1);
        expect(await stored(reader)).toMatchObject([{ id, ...signedOut }]);
      });

      it('sends nothing to whoever was signed in once somebody else is, in the same browser', async () => {
        const reader = await createUserAndLogin(ctx, { permissions: READER });
        const shared = browser();
        const { id } = await shared.turnOn(reader.accessToken);
        await notOpenedFor(unusedDays, reader);
        expect((await call(tom.accessToken, 'DELETE', DEVICE, { endpoint: shared.endpoint })).statusCode).toBe(204);
        await happens('Dune', reader);
        expect(shared.shown()).toEqual([]);
        expect(await stored(reader)).toMatchObject([{ id, ...signedOut, endpointHash: null, secretsEnc: null }]);
      });
    });

    describe('that has only run out', () => {
      async function ranOut(days: number) {
        const reader = await createUserAndLogin(ctx, { permissions: READER });
        const firefox = browser();
        const { id } = await firefox.turnOn(reader.accessToken);
        await notOpenedFor(days, reader);
        return { reader, firefox, id };
      }

      it('gets alerts until BookOrbit was not opened there for 90 days', async () => {
        const { reader, firefox, id } = await ranOut(89.9);
        await happens('Dune', reader);
        expect(firefox.shown()).toEqual([expect.stringContaining('Dune')]);
        expect(await stored(reader)).toMatchObject([{ id, status: 'active' }]);

        await notOpenedFor(90, reader);
        await happens('Emma', reader);
        expect(firefox.shown()).toHaveLength(1);
        expect(await stored(reader)).toMatchObject([{ id, ...signedOut }]);
      });

      it('opens nothing else', async () => {
        const token = await signIn(maya);
        const { id } = await browser().turnOn(token);
        const [mayas] = (await stored(maya)).map(({ sessionId }) => sessionId);
        await notOpenedFor(30, maya);

        expect((await call(token, 'GET', '/auth/me')).statusCode).toBe(401);
        expect((await call(token, 'GET', MINE)).statusCode).toBe(401);
        expect((await call(token, 'PUT', DEVICE, browser().report({ channelId: id }))).statusCode).toBe(401);
        expect((await withCookies(token, '/auth/refresh')).statusCode).toBe(401);
        maya.accessToken = await signIn(maya);
        const shown = (await call(maya.accessToken, 'GET', '/auth/sessions')).json() as Array<{ id: number }>;
        expect(shown.map((session) => session.id)).not.toContain(mayas);
        expect(shown).toHaveLength(1);
      });

      it.each([
        ['switched off', 'PATCH', { status: 'off' }],
        ['deleted', 'DELETE', undefined],
      ] as const)('can be %s from another device, whose list of sign-ins no longer has it', async (_, method, payload) => {
        const { reader, firefox, id } = await ranOut(30);
        const elsewhere = await signIn(reader);
        expect(await list(elsewhere)).toMatchObject([{ id, status: 'active', web_push: { thisDevice: false } }]);
        expect((await call(elsewhere, method, `${MINE}/${id}`, payload)).statusCode).toBeLessThan(300);
        await happens('Dune', reader);
        expect(firefox.shown()).toEqual([]);
      });

      it('is kept by the clean-up for as long as alerts go there, and no other is', async () => {
        const { reader, firefox, id } = await ranOut(0);
        const [withAlerts] = await sessionsOf(reader);
        await signIn(reader);
        await signIn(reader);
        const oidc = { userId: reader.userId, oidcSubject: 'subject', oidcIssuer: 'https://id.example', expiresAt: new Date() };
        await ctx.db.insert(schema.oidcSessions).values([
          { ...oidc, sessionId: withAlerts, idTokenHint: 'token', idpRefreshToken: 'token' },
          { ...oidc, sessionId: null },
        ]);
        const oidcOf = () => ctx.db.select().from(schema.oidcSessions).where(eq(schema.oidcSessions.userId, reader.userId));

        await notOpenedFor(89, reader);
        await ctx.app.get(CleanupService).cleanup();
        expect(await sessionsOf(reader)).toEqual([withAlerts]);
        expect(await oidcOf()).toMatchObject([{ sessionId: withAlerts, idTokenHint: null, idpRefreshToken: null }]);
        await happens('Dune', reader);
        expect(firefox.shown()).toHaveLength(1);

        await notOpenedFor(90, reader);
        await ctx.app.get(CleanupService).cleanup();
        expect(await sessionsOf(reader)).toEqual([]);
        expect(await oidcOf()).toEqual([]);
        await happens('Emma', reader);
        expect(firefox.shown()).toHaveLength(1);
        expect(await stored(reader)).toMatchObject([{ id, ...signedOut }]);
      });

      it('is not kept by the clean-up once somebody ended it', async () => {
        const { reader } = await ranOut(30);
        await ctx.db.update(schema.authSessions).set({ revokedAt: new Date() }).where(eq(schema.authSessions.userId, reader.userId));
        await ctx.app.get(CleanupService).cleanup();
        expect(await sessionsOf(reader)).toEqual([]);
      });
    });

    it('goes on with the next sign-in, although nothing else about the browser is new', async () => {
      const firefox = browser();
      const first = await signIn(maya);
      const { id } = await firefox.turnOn(first);
      const second = await signIn(maya);
      expect((await firefox.start(second, id)).json()).toMatchObject({ id, status: 'active', web_push: { thisDevice: true } });
      await signOut(first);
      await happens('Dune', maya);
      expect(firefox.shown()).toHaveLength(1);
    });

    it('is not paused for an old sign-in when somebody has just signed in there again', async () => {
      const firefox = browser();
      const token = await signIn(maya);
      const { id } = await firefox.turnOn(token);
      const asItWas = await stored(maya);
      await signOut(token);
      await firefox.start(maya.accessToken, id);
      await ctx.app.get(NotificationChannelRepository).pauseSignedOut(asItWas, new Date());
      expect(await stored(maya)).toMatchObject([{ id, status: 'active' }]);
    });

    it('stays the same sign-in when its token is refreshed', async () => {
      const token = await signIn(maya);
      const firefox = browser();
      const { id } = await firefox.turnOn(token);
      const [before] = await stored(maya);
      const refreshed = signedIn(await withCookies(token, '/auth/refresh'));
      expect((await firefox.start(refreshed, id)).json()).toMatchObject({ web_push: { thisDevice: true } });
      expect(await stored(maya)).toEqual([before]);
    });

    it('is shown as over in the list before the next message finds out', async () => {
      const { id } = await browser().turnOn(await signIn(maya));
      await ctx.db.update(schema.authSessions).set({ revokedAt: new Date() }).where(eq(schema.authSessions.userId, maya.userId));
      maya.accessToken = await signIn(maya);
      expect(await list(maya.accessToken)).toMatchObject([{ id, ...signedOut }]);
    });

    it('can be deleted from another device while it is over', async () => {
      const token = await signIn(maya);
      const { id } = await browser().turnOn(token);
      await signOut(token);
      expect((await call(maya.accessToken, 'DELETE', `${MINE}/${id}`)).statusCode).toBe(204);
      expect(await stored(maya)).toEqual([]);
    });
  });

  describe('two accounts in one browser', () => {
    it('moves to whoever turned it on last, and back', async () => {
      const shared = browser();
      const ofMaya = await shared.turnOn(maya.accessToken);
      const ofTom = await shared.turnOn(tom.accessToken);

      await happens('Dune', maya, tom);
      expect(shared.shown()).toHaveLength(1);
      expect(await stored(maya)).toMatchObject([{ id: ofMaya.id, ...signedOut, sessionId: null, endpointHash: null, secretsEnc: null }]);
      expect(await stored(tom)).toMatchObject([{ id: ofTom.id, status: 'active' }]);

      const again = await signIn(maya);
      expect((await shared.start(again, ofMaya.id)).json()).toMatchObject({ id: ofMaya.id, status: 'active', web_push: { thisDevice: true } });
      expect(await stored(tom)).toMatchObject([signedOut]);
      await happens('Emma', maya, tom);
      expect(shared.shown()).toHaveLength(2);
    });

    it('ends for the first one when the second only gives the address up', async () => {
      const shared = browser();
      const { id } = await shared.turnOn(maya.accessToken);
      expect((await call(tom.accessToken, 'DELETE', DEVICE, { endpoint: shared.endpoint })).statusCode).toBe(204);
      expect(await stored(maya)).toMatchObject([{ id, ...signedOut, endpointHash: null }]);
      await happens('Dune', maya);
      expect(shared.shown()).toEqual([]);
    });

    it('never belongs to two, also when both report it at the same moment', async () => {
      const shared = browser();
      const tokens = [maya.accessToken, tom.accessToken];
      const before = [(await shared.turnOn(tokens[0])).id, (await shared.turnOn(tokens[1])).id];
      await Promise.all(Array.from({ length: 12 }, (_, index) => shared.turnOn(tokens[index % 2], { channelId: before[index % 2] })));
      const rows = [...(await stored(maya)), ...(await stored(tom))];
      expect(rows).toHaveLength(2);
      expect(rows.filter(({ status, endpointHash }) => status === 'active' && endpointHash !== null)).toHaveLength(1);
      await happens('Dune', maya, tom);
      expect(shared.shown()).toHaveLength(1);
    });
  });

  describe('giving it up', () => {
    it('deletes the channel of that browser and no other, and does not mind doing it twice', async () => {
      const [laptop, phone] = [browser(), browser()];
      await laptop.turnOn(maya.accessToken);
      const kept = await phone.turnOn(await signIn(maya));
      for (let time = 0; time < 2; time++) {
        expect((await call(maya.accessToken, 'DELETE', DEVICE, { endpoint: laptop.endpoint })).statusCode).toBe(204);
        expect((await stored(maya)).map(({ id }) => id)).toEqual([kept.id]);
      }
    });

    describe.each([404, 410])('a push service that answers %i', (status) => {
      /** From now on it knows this address no more. */
      const forgets = (endpoint: string) =>
        pushService.answers.splice(0, 1, (response, { path }) => respond(endpoint.endsWith(path) ? status : 201)(response, {} as never));

      it('ends the address and nothing else, and the next start there brings it back without a question', async () => {
        const [dead, alive] = [browser(), browser()];
        const { id } = await dead.turnOn(maya.accessToken);
        await call(maya.accessToken, 'PATCH', `${MINE}/${id}`, { name: 'Kitchen', hideDetails: true });
        const kept = await alive.turnOn(await signIn(maya));
        const old = dead.endpoint;
        forgets(old);
        await happens('Dune', maya);

        const gone = { id, name: 'Kitchen', events: EVENTS, status: 'paused', pauseReason: 'gone' };
        expect(await stored(maya)).toMatchObject([
          { ...gone, sessionId: null, secretsEnc: null },
          { id: kept.id, status: 'active' },
        ]);
        expect(await lastMessage(id)).toEqual({ status: 'dropped', errorCode: 'gone' });
        expect(alive.shown()).toHaveLength(1);
        expect(await pausedNotices(maya)).toEqual([]);
        expect(await list(maya.accessToken)).toMatchObject([{ ...gone, web_push: { thisDevice: false } }, { id: kept.id }]);

        // The browser may not have heard of it, and would otherwise come back with the dead one each time.
        const same = await dead.start(maya.accessToken, id);
        expect({ status: same.statusCode, ...same.json() }).toMatchObject({ status: 409, errorCode: 'DEVICE_ADDRESS_OUTDATED' });
        expect((await call(maya.accessToken, 'PUT', DEVICE, dead.report({ events: EVENTS }))).statusCode).toBe(409);
        dead.subscribe();
        expect((await dead.start(maya.accessToken, id)).json()).toMatchObject({ id, name: 'Kitchen', hideDetails: true, status: 'active' });
        await happens('Emma', maya);
        expect(dead.shown()).toHaveLength(1);
        expect(pushService.requests.filter(({ path }) => old.endsWith(path))).toHaveLength(1);
      });
    });

    it('is cleaned away 90 days after it stopped, when nobody came back', async () => {
      const { userId } = maya;
      const stopped = { userId, service: 'web_push' as const, events: EVENTS, status: 'paused' as const };
      const over = daysAgo(90.1);
      const row = (name: string, values: object) => ({ ...stopped, name, updatedAt: over, pausedAt: over, ...values });
      const off = { status: 'off' as const, pausedAt: null };
      await ctx.db
        .insert(schema.notificationChannels)
        .values([
          row('Signed out', { pauseReason: 'signed_out' }),
          row('Gone', { pauseReason: 'gone' }),
          row('Off, and then the browser went', off),
          row('Signed out: 89 days', { pauseReason: 'signed_out', pausedAt: daysAgo(89) }),
          row('Off', { ...off, secretsEnc: 'sealed' }),
          row('Other reason', { pauseReason: 'secret_unreadable' }),
          row('Another service', { service: 'ntfy', pauseReason: 'gone' }),
          row('On', { status: 'active', pausedAt: null }),
        ]);
      await ctx.app.get(NotificationCleanupJob).runCleanup();
      expect((await stored(maya)).map(({ name }) => name)).toEqual(['Signed out: 89 days', 'Off', 'Other reason', 'Another service', 'On']);
    });

    it('keeps a channel whose browser had a new address by the time the old one was refused', async () => {
      const firefox = browser();
      const { id } = await firefox.turnOn(maya.accessToken);
      const old = firefox.endpoint;
      pushService.answers.splice(0, 1, (response, { path }) => {
        if (!old.endsWith(path)) return respond(201)(response, {} as never);
        firefox.subscribe();
        void firefox.start(maya.accessToken, id).then(() => respond(410)(response, {} as never));
      });
      await happens('Dune', maya);
      expect(await stored(maya)).toMatchObject([{ id, status: 'active' }]);
      await vi.waitFor(() => expect(firefox.shown()).toEqual([expect.stringContaining('Dune')]), { timeout: 10_000 });
    });

    it('goes with the account', async () => {
      const reader = await createUserAndLogin(ctx, { permissions: READER });
      await browser().turnOn(reader.accessToken);
      await ctx.db.delete(schema.users).where(eq(schema.users.id, reader.userId));
      expect(await stored(reader)).toEqual([]);
    });
  });

  it('never showed the address of a browser, nor kept one that can be read', async () => {
    const firefox = browser();
    await firefox.turnOn(maya.accessToken);
    await list(maya.accessToken);
    expect(JSON.stringify(await stored(maya))).not.toContain('push.example.com');
    expect(answers.length).toBeGreaterThan(100);
    expect(answers.filter((answer) => answer.includes('push.example.com/send/'))).toEqual([]);
  });
});
