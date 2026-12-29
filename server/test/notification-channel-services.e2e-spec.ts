import { and, eq } from 'drizzle-orm';
import {
  NotificationType,
  Permission,
  channelPresetEvents,
  type ChannelCodeSent,
  type ChannelMailServers,
  type ChannelTelegramLink,
  type ChannelTelegramLinkCheck,
  type PersonalChannel,
  type PersonalChannelList,
  type SharedChannel,
} from '@bookorbit/types';

import * as schema from '../src/db/schema';
import { EmailTransportService, type SmtpConfig } from '../src/modules/email/email-transport.service';
import { startSmtpSink, type SmtpSink } from '../src/modules/email/testing/smtp-sink';
import { TelegramApi } from '../src/modules/notification/channels/adapters/telegram/telegram-api';
import { TelegramUpdates } from '../src/modules/notification/channels/adapters/telegram/telegram-updates.service';
import { ChannelCodeRepository } from '../src/modules/notification/channels/channel-code.repository';
import { ChannelDispatcher } from '../src/modules/notification/channels/channel-dispatcher.service';
import { ChannelHttp } from '../src/modules/notification/channels/channel-http';
import { ChannelSecretsService } from '../src/modules/notification/channels/channel-secrets.service';
import { ChannelSignals } from '../src/modules/notification/channels/channel-signals.service';
import { ChannelTestLimiter } from '../src/modules/notification/channels/channel-test-limiter';
import { ChannelWorker } from '../src/modules/notification/channels/channel-worker.service';
import { NotificationChannelRepository } from '../src/modules/notification/channels/notification-channel.repository';
import { FakeTelegram } from '../src/modules/notification/channels/testing/fake-telegram';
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
const BOT_TOKEN = '123456:never-shown-part';
const APP_TOKEN = 'a'.repeat(30);
const READER = [Permission.NotificationAccess, Permission.BookRequestAccess];
const NOTHING = { preset: 'custom', requestEvents: [], levels: {}, newBooks: 'off' };

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';

/** What the services of phase 3 need a real database for: codes, links, a row for each address, and shares of an admin's keys. */
describe('Notification channels with codes, links and keys of others (e2e)', { timeout: 60_000 }, () => {
  let ctx!: AuthorizationMatrixE2EContext;
  let admin!: TestUserSession;
  let maya!: TestUserSession;
  let tom!: TestUserSession;
  let sink!: SmtpSink;
  let mailServerId!: number;
  /** Every answer a reader got: nothing of the admin's may be in any of them. */
  const answers: string[] = [];

  beforeAll(async () => {
    ctx = await createAuthorizationMatrixE2EContext();
    await ctx.db.delete(schema.notificationChannels);
    admin = await createUserAndLogin(ctx, { permissions: [...READER, Permission.ManageAppSettings] });
    maya = await createUserAndLogin(ctx, { permissions: READER });
    tom = await createUserAndLogin(ctx, { permissions: READER });
  }, 240_000);

  afterAll(async () => {
    await ctx.db.delete(schema.notificationChannels);
    await ctx.db.delete(schema.emailProviders);
    await closeAuthorizationMatrixE2EContext(ctx);
  });

  beforeEach(async () => {
    vi.spyOn(ctx.app.get(ChannelTestLimiter), 'take').mockReturnValue(null);
    // Real waiting, but not for as long.
    const transport = ctx.app.get(EmailTransportService, { strict: false });
    const build = transport.buildTransporter.bind(transport);
    vi.spyOn(transport, 'buildTransporter').mockImplementation((config: SmtpConfig) =>
      build({ ...config, timeouts: { connectMs: 300, greetingMs: 300, idleMs: 300 } }),
    );
    sink = await startSmtpSink();
    const [server] = await ctx.db
      .insert(schema.emailProviders)
      .values({
        name: `Household ${Date.now()}`,
        host: '127.0.0.1',
        port: sink.port,
        fromAddress: 'library@example.com',
        auth: false,
        startTls: false,
        isSystemProvider: true,
      })
      .returning();
    mailServerId = server.id;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await settled();
    await ctx.db.delete(schema.notificationChannels);
    await ctx.db.delete(schema.notificationChannelCodes);
    await ctx.db.delete(schema.emailProviders);
    await sink.close();
  });

  async function settled(): Promise<void> {
    await ctx.app.get(ChannelDispatcher).idle();
    await ctx.app.get(ChannelWorker).idle();
  }

  async function call(session: TestUserSession, method: Method, url: string, payload?: unknown) {
    const response = await ctx.app.inject({
      method,
      url: `/api/v1${url}`,
      headers: authHeader(session.accessToken),
      ...(payload === undefined ? {} : { payload: payload as object }),
    });
    if (session !== admin) answers.push(response.body);
    return response;
  }

  async function made<T>(session: TestUserSession, url: string, payload: unknown): Promise<T> {
    const response = await call(session, 'POST', url, payload);
    expect(response.statusCode, response.body).toBe(201);
    return response.json() as T;
  }

  const listed = async (session: TestUserSession, id: number) =>
    ((await call(session, 'GET', MINE)).json() as PersonalChannelList).channels.find((channel) => channel.id === id) as PersonalChannel;
  const stored = async (id: number) => (await ctx.db.select().from(schema.notificationChannels).where(eq(schema.notificationChannels.id, id)))[0];
  const deliveriesOf = (id: number) => ctx.db.select().from(schema.notificationDeliveries).where(eq(schema.notificationDeliveries.channelId, id));
  const own = (service: string, sharedChannelId: number | undefined, input: object, name = 'Mine') => ({
    service,
    ...(sharedChannelId === undefined ? {} : { sharedChannelId }),
    name,
    events: channelPresetEvents('requests_and_problems', 'personal'),
    [service]: input,
  });

  async function happens(...sessions: TestUserSession[]): Promise<void> {
    await ctx.app.get(NotificationService).notify({
      type: NotificationType.BookRequestApproved,
      title: 'Approved',
      actionUrl: '/requests',
      scope: { kind: 'users', userIds: sessions.map(({ userId }) => userId) },
      facts: { request: { id: 7, status: 'approved', formats: ['ebook'] }, book: { title: 'Dune' } },
    });
    await settled();
  }

  describe('email', () => {
    const shareEmail = (overrides: object = {}) =>
      made<SharedChannel>(admin, SHARED, {
        service: 'email',
        name: 'Household mail',
        events: NOTHING,
        email: { mailServerId, addresses: ['admin@example.com'] },
        openToReaders: true,
        ...overrides,
      });
    const codeIn = (raw: string) => /(\d{6}) is your BookOrbit code/.exec(raw)?.[1] ?? '';
    const wrong = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, '0');

    async function unconfirmed(session = maya, address = 'maya@example.com') {
      const shared = await shareEmail();
      return { shared, mine: await made<PersonalChannel>(session, MINE, own('email', shared.id, { address })) };
    }

    it('offers the mail server of the app and shared ones, never what somebody keeps for themselves', async () => {
      const values = { host: 'mail.example.com', port: 587, userId: admin.userId };
      await ctx.db.insert(schema.emailProviders).values([
        { ...values, name: 'Shared one', isShared: true },
        { ...values, name: 'My own' },
      ]);
      const { servers } = (await call(admin, 'GET', `${SHARED}/mail-servers`)).json() as ChannelMailServers;
      expect(servers.map(({ name, isSystem }) => [name.split(' ')[0], isSystem])).toEqual([
        ['Household', true],
        ['Shared', false],
      ]);
      expect(Object.keys(servers[0]).sort()).toEqual(['id', 'isSystem', 'name']);
      const [mine] = await ctx.db.select().from(schema.emailProviders).where(eq(schema.emailProviders.name, 'My own'));
      const refused = await call(admin, 'POST', SHARED, {
        service: 'email',
        name: 'Private',
        events: NOTHING,
        email: { mailServerId: mine.id, addresses: ['admin@example.com'] },
      });
      expect(refused.json()).toMatchObject({ errorCode: 'CHANNEL_INVALID', errorMeta: { field: 'mailServerId' } });
    });

    it('sends a reader nothing but the code until they have typed it', async () => {
      const { shared, mine } = await unconfirmed();
      expect(mine).toMatchObject({ status: 'unconfirmed', confirmed: false, readerPart: { email: { address: 'maya@example.com' } } });
      await happens(maya);
      expect(await deliveriesOf(mine.id)).toEqual([]);
      for (const test of [
        { channelId: mine.id, service: 'email' },
        { sharedChannelId: shared.id, service: 'email', email: { address: 'stranger@example.com' } },
      ]) {
        const response = await call(maya, 'POST', `${MINE}/test`, test);
        expect({ status: response.statusCode, ...response.json() }).toMatchObject({ status: 409, errorCode: 'CHANNEL_NOT_CONFIRMED' });
      }
      expect(sink.mails).toEqual([]);

      expect(await made<ChannelCodeSent>(maya, `${MINE}/${mine.id}/code`, undefined)).toMatchObject({ codesLeft: 4 });
      expect(sink.mails.map(({ to }) => to)).toEqual(['maya@example.com']);
      const code = codeIn(sink.mails[0].raw);

      const no = await call(maya, 'POST', `${MINE}/${mine.id}/confirm`, { code: wrong(code) });
      expect(no.json()).toMatchObject({ errorCode: 'CODE_WRONG', errorMeta: { left: 4 } });
      const yes = await call(maya, 'POST', `${MINE}/${mine.id}/confirm`, { code });
      expect(yes.json()).toMatchObject({ status: 'active', confirmed: true });

      await happens(maya);
      expect(sink.mails.map(({ to }) => to)).toEqual(['maya@example.com', 'maya@example.com']);
      expect(sink.mails[1].raw).toContain('Subject: Dune was approved');
      // The admin's own address is not the reader's to write to.
      expect(sink.mails.every(({ raw }) => !raw.includes('admin@example.com'))).toBe(true);
    });

    it('keeps of a code what is of no use to somebody who reads the table', async () => {
      const { mine } = await unconfirmed();
      await made(maya, `${MINE}/${mine.id}/code`, undefined);
      const code = codeIn(sink.mails[0].raw);
      const [row] = await ctx.db.select().from(schema.notificationChannelCodes);
      expect(JSON.stringify(row)).not.toContain(code);
      const { createHash } = await import('crypto');
      for (const text of [code, `maya@example.com${code}`, `${maya.userId}:${code}`]) {
        expect(row.codeHash).not.toBe(createHash('sha256').update(text).digest('hex'));
      }
    });

    it('gives a code five tries, also when they all come at once', async () => {
      const { mine } = await unconfirmed();
      await made(maya, `${MINE}/${mine.id}/code`, undefined);
      const code = codeIn(sink.mails[0].raw);
      const tries = await Promise.all(Array.from({ length: 8 }, () => call(maya, 'POST', `${MINE}/${mine.id}/confirm`, { code: wrong(code) })));
      const said = tries.map((response) => (response.json() as { errorCode: string; errorMeta?: { left?: number } }).errorMeta?.left ?? 'expired');
      expect(said.sort()).toEqual([1, 2, 3, 4, 'expired', 'expired', 'expired', 'expired']);
      const late = await call(maya, 'POST', `${MINE}/${mine.id}/confirm`, { code });
      expect(late.json()).toMatchObject({ errorCode: 'CODE_EXPIRED' });
      expect(await listed(maya, mine.id)).toMatchObject({ status: 'unconfirmed' });
    });

    it('sends five codes a day to one reader, over all their channels, and none more when they ask together', async () => {
      const { shared, mine } = await unconfirmed();
      const second = await made<PersonalChannel>(maya, MINE, own('email', shared.id, { address: 'somebody@example.com' }, 'Second'));
      const asked = await Promise.all(Array.from({ length: 8 }, (_, index) => call(maya, 'POST', `${MINE}/${index % 2 ? mine.id : second.id}/code`)));
      expect(asked.filter(({ statusCode }) => statusCode === 201)).toHaveLength(5);
      const refused = asked.filter(({ statusCode }) => statusCode === 429);
      expect(refused).toHaveLength(3);
      expect(refused[0].json()).toMatchObject({ errorCode: 'CODE_LIMIT_REACHED', errorMeta: { limit: 5 } });
      expect(sink.mails).toHaveLength(5);
      const theirs = await made<PersonalChannel>(tom, MINE, own('email', shared.id, { address: 'tom@example.com' }));
      expect((await call(tom, 'POST', `${MINE}/${theirs.id}/code`)).statusCode).toBe(201);
    });

    it('counts a code only while it is the newest, and for half an hour', async () => {
      const { mine } = await unconfirmed();
      const confirm = async (code: string) => (await call(maya, 'POST', `${MINE}/${mine.id}/confirm`, { code })).json() as { errorCode?: string };
      await made(maya, `${MINE}/${mine.id}/code`, undefined);
      await made(maya, `${MINE}/${mine.id}/code`, undefined);
      const [first, second] = sink.mails.map(({ raw }) => codeIn(raw));
      if (first !== second) expect(await confirm(first)).toMatchObject({ errorCode: 'CODE_WRONG' });
      await ctx.db.update(schema.notificationChannelCodes).set({ expiresAt: new Date(Date.now() - 1) });
      expect(await confirm(second)).toMatchObject({ errorCode: 'CODE_EXPIRED' });
    });

    it('starts over with another address: neither the proof nor an old code counts for it', async () => {
      const { mine } = await unconfirmed();
      const change = async (address: string) => (await call(maya, 'PATCH', `${MINE}/${mine.id}`, { email: { address } })).json() as PersonalChannel;
      await made(maya, `${MINE}/${mine.id}/code`, undefined);
      const code = codeIn(sink.mails[0].raw);
      await change('victim@example.com');
      const stolen = await call(maya, 'POST', `${MINE}/${mine.id}/confirm`, { code });
      expect(stolen.json()).toMatchObject({ errorCode: 'CODE_WRONG' });

      await change('maya@example.com');
      expect((await call(maya, 'POST', `${MINE}/${mine.id}/confirm`, { code })).json()).toMatchObject({ status: 'active' });
      // A new name changes nothing, a new address does.
      expect((await call(maya, 'PATCH', `${MINE}/${mine.id}`, { name: 'Renamed', email: { address: 'maya@example.com' } })).json()).toMatchObject({
        status: 'active',
        confirmed: true,
      });
      // Nor does the same address in other letters.
      expect(await change('Maya@Example.com')).toMatchObject({ status: 'active', readerPart: { email: { address: 'Maya@Example.com' } } });
      expect(await change('victim@example.com')).toMatchObject({ status: 'unconfirmed', confirmed: false });
      sink.mails.length = 0;
      await happens(maya);
      expect(sink.mails).toEqual([]);

      // Back at the first one, its code was used once already.
      expect(await change('maya@example.com')).toMatchObject({ status: 'unconfirmed' });
      const used = await call(maya, 'POST', `${MINE}/${mine.id}/confirm`, { code });
      expect(used.json()).toMatchObject({ errorCode: 'CODE_EXPIRED' });
      expect(await listed(maya, mine.id)).toMatchObject({ status: 'unconfirmed' });
    });

    it('does not tell whether an address belongs to somebody, and counts the code either way', async () => {
      const { mine } = await unconfirmed(maya, 'nobody@example.com');
      sink.script.RCPT = '550 no such user';
      const refused = await call(maya, 'POST', `${MINE}/${mine.id}/code`);
      expect({ status: refused.statusCode, body: refused.json() }).toEqual({
        status: 201,
        body: { expiresAt: expect.any(String), codesLeft: 4 },
      });
      sink.script.RCPT = undefined;
      expect(await made(maya, `${MINE}/${mine.id}/code`, undefined)).toMatchObject({ codesLeft: 3 });
    });

    it('says when the mail server does not work, and does not count that as a code that was sent', async () => {
      const { mine } = await unconfirmed();
      for (const script of [{ greeting: '554 closed' }, { MAIL: 'drop' }]) {
        Object.assign(sink.script, script);
        const failed = await call(maya, 'POST', `${MINE}/${mine.id}/code`);
        expect({ status: failed.statusCode, body: failed.json() }).toMatchObject({ status: 409, body: { errorCode: 'SERVICE_UNREACHABLE' } });
        sink.script.greeting = sink.script.MAIL = undefined;
      }
      expect(await made(maya, `${MINE}/${mine.id}/code`, undefined)).toMatchObject({ codesLeft: 4 });
    });

    it('takes a code that was not sent for no code, and the one before it still counts', async () => {
      const { mine } = await unconfirmed();
      await made(maya, `${MINE}/${mine.id}/code`, undefined);
      sink.script.end = '451 try later';
      expect((await call(maya, 'POST', `${MINE}/${mine.id}/code`)).statusCode).toBe(409);
      const [sent, unsent] = sink.mails.map(({ raw }) => codeIn(raw));
      const confirm = async (code: string) => (await call(maya, 'POST', `${MINE}/${mine.id}/confirm`, { code })).json() as object;
      if (sent !== unsent) expect(await confirm(unsent)).toMatchObject({ errorCode: 'CODE_WRONG', errorMeta: { left: 4 } });
      expect(await confirm(sent)).toMatchObject({ status: 'active', confirmed: true });
    });

    it('counts a code the mail server may have as sent, and it works', async () => {
      const { mine } = await unconfirmed();
      sink.script.end = 'hang';
      expect(await made(maya, `${MINE}/${mine.id}/code`, undefined)).toMatchObject({ codesLeft: 4 });
      const response = await call(maya, 'POST', `${MINE}/${mine.id}/confirm`, { code: codeIn(sink.mails[0].raw) });
      expect(response.json()).toMatchObject({ status: 'active' });
    });

    it('is asked for twenty times a day at most, however few of them are sent', async () => {
      const { mine } = await unconfirmed();
      const ask = (times: number) => Promise.all(Array.from({ length: times }, () => call(maya, 'POST', `${MINE}/${mine.id}/code`)));
      sink.script.MAIL = '451 not now';
      expect((await ask(18)).map(({ statusCode }) => statusCode)).toEqual(Array(18).fill(409));
      sink.script.MAIL = undefined;
      expect(await made(maya, `${MINE}/${mine.id}/code`, undefined)).toMatchObject({ codesLeft: 1 });
      const asked = await ask(3);
      expect(asked.map(({ statusCode }) => statusCode).sort()).toEqual([201, 429, 429]);
      expect(asked.find(({ statusCode }) => statusCode === 429)?.json()).toMatchObject({
        errorCode: 'CODE_LIMIT_REACHED',
        errorMeta: { limit: 20 },
      });
      expect(sink.mails).toHaveLength(2);
    });

    it('sends no code for a channel that is confirmed already', async () => {
      const { mine } = await unconfirmed();
      await made(maya, `${MINE}/${mine.id}/code`, undefined);
      await call(maya, 'POST', `${MINE}/${mine.id}/confirm`, { code: codeIn(sink.mails[0].raw) });
      const again = await call(maya, 'POST', `${MINE}/${mine.id}/code`);
      expect({ status: again.statusCode, ...again.json() }).toMatchObject({ status: 400, errorCode: 'CHANNEL_INVALID' });
      expect(sink.mails).toHaveLength(1);
    });

    it('belongs to its reader: nobody else can ask for a code, or use one', async () => {
      const { shared, mine } = await unconfirmed();
      await made(maya, `${MINE}/${mine.id}/code`, undefined);
      const code = codeIn(sink.mails[0].raw);
      for (const session of [tom, admin]) {
        expect((await call(session, 'POST', `${MINE}/${mine.id}/code`)).statusCode).toBe(404);
        expect((await call(session, 'POST', `${MINE}/${mine.id}/confirm`, { code })).statusCode).toBe(404);
      }
      const theirs = await made<PersonalChannel>(tom, MINE, own('email', shared.id, { address: 'maya@example.com' }));
      await made(tom, `${MINE}/${theirs.id}/code`, undefined);
      if (codeIn(sink.mails[1].raw) !== code) {
        expect((await call(tom, 'POST', `${MINE}/${theirs.id}/confirm`, { code })).json()).toMatchObject({ errorCode: 'CODE_WRONG' });
      }
      expect(sink.mails).toHaveLength(2);
    });

    it('waits for its code whatever switches it on', async () => {
      const { shared, mine } = await unconfirmed();
      const set = async (status: string) => ((await call(maya, 'PATCH', `${MINE}/${mine.id}`, { status })).json() as PersonalChannel).status;
      expect(await set('off')).toBe('off');
      expect(await set('active')).toBe('unconfirmed');
      await call(admin, 'PATCH', `${SHARED}/${shared.id}`, { openToReaders: false });
      expect(await listed(maya, mine.id)).toMatchObject({ status: 'paused', pauseReason: 'base_unavailable' });
      const notices = await ctx.db
        .select()
        .from(schema.notifications)
        .where(and(eq(schema.notifications.userId, maya.userId), eq(schema.notifications.type, NotificationType.NotificationChannelPaused)));
      // It never sent anything, so there is nothing they would miss.
      expect(notices).toEqual([]);
      await call(admin, 'PATCH', `${SHARED}/${shared.id}`, { openToReaders: true });
      expect(await listed(maya, mine.id)).toMatchObject({ status: 'unconfirmed' });
    });

    it('cannot be set up by a reader alone', async () => {
      for (const [service, input] of [
        ['email', { mailServerId, addresses: ['maya@example.com'] }],
        ['email', { address: 'maya@example.com' }],
        ['apprise', { server: 'https://apprise.example.com', key: 'maya' }],
      ] as const) {
        for (const response of [
          await call(maya, 'POST', MINE, own(service, undefined, input)),
          await call(maya, 'POST', `${MINE}/test`, { service, [service]: input }),
        ]) {
          expect({ service, status: response.statusCode, ...response.json() }).toMatchObject({ status: 400, errorCode: 'SERVICE_UNAVAILABLE' });
        }
      }
      expect(sink.mails).toEqual([]);
    });

    describe('to several addresses', () => {
      const addresses = ['one@example.com', 'two@example.com', 'three@example.com'];
      const shareWithAll = () =>
        shareEmail({ events: channelPresetEvents('requests_and_problems', 'shared'), email: { mailServerId, addresses }, openToReaders: false });
      const failed = () =>
        ctx.app.get(NotificationService).notify({
          type: NotificationType.ScanFailed,
          title: 'Scan failed',
          scope: { kind: 'permission', permission: Permission.ManageLibraries },
          facts: { library: { id: 1, name: 'Fiction' }, reason: 'timeout' },
        });

      it('sends one mail each, and only to the one that failed again', async () => {
        const { id } = await shareWithAll();
        sink.script.RCPT = (line) => (line.includes('one@') ? '550 no such user' : undefined);
        await failed();
        await settled();
        expect(sink.mails.map(({ to }) => to).sort()).toEqual(['three@example.com', 'two@example.com']);
        const rows = await deliveriesOf(id);
        expect(rows.map(({ recipient, status }) => [recipient, status]).sort()).toEqual([
          ['one@example.com', 'failed'],
          ['three@example.com', 'delivered'],
          ['two@example.com', 'delivered'],
        ]);
        // The one that needs somebody, although the others are as new and it is the last by number.
        const last = '00000000-0000-4000-8000-000000000000';
        await ctx.db.update(schema.notificationDeliveries).set({ id: last }).where(eq(schema.notificationDeliveries.recipient, 'one@example.com'));
        const { channels } = (await call(admin, 'GET', SHARED)).json() as { channels: SharedChannel[] };
        expect(channels[0].lastDelivery).toMatchObject({ status: 'failed', recipient: 'one@example.com', errorCode: 'recipient_refused' });

        sink.script.RCPT = undefined;
        sink.mails.length = 0;
        expect((await call(admin, 'POST', `${SHARED}/deliveries/${last}/resend`)).statusCode).toBe(200);
        await settled();
        expect(sink.mails.map(({ to }) => to)).toEqual(['one@example.com']);
      });

      it('goes on when a mail server refuses one message at more addresses than messages it takes to pause', async () => {
        const seven = Array.from({ length: 7 }, (_, index) => `person${index}@example.com`);
        const { id } = await shareEmail({
          events: channelPresetEvents('requests_and_problems', 'shared'),
          email: { mailServerId, addresses: seven },
        });
        sink.script.end = '554 looks like spam';
        await failed();
        await settled();
        expect((await deliveriesOf(id)).map(({ status, tries, errorCode }) => [status, tries, errorCode])).toEqual(
          seven.map(() => ['failed', 1, 'bad_request']),
        );
        expect(await stored(id)).toMatchObject({ status: 'active', rejectedInARow: 1 });
      });

      it('lets one address wait without the others', async () => {
        const { id } = await shareWithAll();
        sink.script.RCPT = (line) => (line.includes('one@') ? '451 greylisted' : undefined);
        await failed();
        await settled();
        expect(sink.mails.map(({ to }) => to).sort()).toEqual(['three@example.com', 'two@example.com']);
        const [waiting] = (await deliveriesOf(id)).filter(({ status }) => status === 'waiting');
        expect(waiting).toMatchObject({ recipient: 'one@example.com', tries: 1, errorCode: 'recipient_refused' });
        expect(waiting.dueAt.getTime()).toBeGreaterThan(Date.now() + 20_000);
        expect(await stored(id)).toMatchObject({ status: 'active', failingSince: null, nextAttemptAt: null });

        // Taken out of the list meanwhile, so it gets nothing any more.
        await call(admin, 'PATCH', `${SHARED}/${id}`, { email: { addresses: addresses.slice(1) } });
        await ctx.db.update(schema.notificationDeliveries).set({ dueAt: new Date() }).where(eq(schema.notificationDeliveries.id, waiting.id));
        sink.script.RCPT = undefined;
        await ctx.app.get(ChannelWorker).tick();
        await settled();
        expect(sink.mails).toHaveLength(2);
        expect((await deliveriesOf(id)).find((row) => row.id === waiting.id)).toMatchObject({ status: 'dropped' });
      });

      it('brings no second copy when the mail server has a mail and does not answer', async () => {
        const { id } = await shareEmail({
          events: channelPresetEvents('requests_and_problems', 'shared'),
          email: { mailServerId, addresses: ['one@example.com'] },
        });
        sink.script.end = 'hang';
        await failed();
        await settled();
        expect(sink.mails).toHaveLength(1);
        expect(await deliveriesOf(id)).toEqual([expect.objectContaining({ status: 'failed', errorCode: 'timed_out', tries: 1 })]);
        expect((await stored(id)).nextAttemptAt).not.toBeNull();

        sink.script.end = undefined;
        await ctx.db.update(schema.notificationChannels).set({ nextAttemptAt: new Date() }).where(eq(schema.notificationChannels.id, id));
        await ctx.app.get(ChannelWorker).tick();
        await settled();
        expect(sink.mails).toHaveLength(1);
      });

      it('stops when its mail server was deleted', async () => {
        const { id } = await shareWithAll();
        await ctx.db.delete(schema.emailProviders);
        await failed();
        await settled();
        expect(await stored(id)).toMatchObject({ status: 'paused', pauseReason: 'gone' });
        expect(sink.mails).toEqual([]);
      });
    });
  });

  describe('Telegram', () => {
    let telegram!: FakeTelegram;

    beforeEach(() => {
      telegram = new FakeTelegram();
      telegram.chats.set('-5', { id: -5, type: 'supergroup', title: 'Secret family group' });
      vi.spyOn(ctx.app.get(TelegramApi), 'call').mockImplementation(telegram.api.call as never);
    });

    const shareBot = () =>
      made<SharedChannel>(admin, SHARED, {
        service: 'telegram',
        name: 'Our bot',
        events: NOTHING,
        telegram: { token: BOT_TOKEN, chatId: '-5' },
        openToReaders: true,
      });
    const codeOf = ({ url }: ChannelTelegramLink) => /^https:\/\/t\.me\/our_books_bot\?start=([A-Za-z0-9_-]{32})$/.exec(url)?.[1] ?? '';
    const link = (session: TestUserSession, id: number) => made<ChannelTelegramLink>(session, `${MINE}/${id}/telegram-link`, undefined);
    const check = async (session: TestUserSession, id: number) => {
      const response = await call(session, 'POST', `${MINE}/${id}/telegram-link/check`);
      expect(response.statusCode, response.body).toBe(200);
      return response.json() as ChannelTelegramLinkCheck;
    };

    it('shows the chats of a bot to the admin, and to a reader only those of a bot of their own', async () => {
      telegram.write({ id: 71, first_name: 'Maya' }, 'hello');
      telegram.member({ id: -5, title: 'Secret family group' }, 'member');
      const asked = await call(admin, 'POST', `${SHARED}/telegram/chats`, { token: BOT_TOKEN });
      expect(asked.json()).toEqual({
        bot: 'our_books_bot',
        chats: [
          { id: '71', name: 'Maya', kind: 'private', members: null },
          { id: '-5', name: 'Secret family group', kind: 'group', members: 4 },
        ],
      });
      const shared = await shareBot();
      // Its token is saved, and the admin does not have to type it again.
      expect((await call(admin, 'POST', `${SHARED}/telegram/chats`, { channelId: shared.id })).json()).toMatchObject({ bot: 'our_books_bot' });

      const mine = await made<PersonalChannel>(maya, MINE, own('telegram', shared.id, {}));
      const refusals = [
        [{ channelId: shared.id }, 404],
        [{ channelId: mine.id }, 400],
        [{}, 400],
      ] as const;
      for (const [payload, status] of refusals) {
        expect((await call(maya, 'POST', `${MINE}/telegram/chats`, payload)).statusCode).toBe(status);
      }
    });

    it('leaves the readers of a bot out of the admin’s list, however they came to it', async () => {
      const shared = await shareBot();
      const chats = async () =>
        ((await call(admin, 'POST', `${SHARED}/telegram/chats`, { channelId: shared.id })).json() as { chats: { name: string }[] }).chats.map(
          ({ name }) => name,
        );
      const mine = await made<PersonalChannel>(maya, MINE, own('telegram', shared.id, {}));
      telegram.write({ id: 71, first_name: 'Maya' }, 'hello');
      telegram.write({ id: 72, first_name: 'Admin' }, '/start');
      telegram.member({ id: -5, title: 'Secret family group' }, 'member');
      expect(await chats()).toEqual(['Maya', 'Admin', 'Secret family group']);

      const code = codeOf(await link(maya, mine.id));
      telegram.write({ id: 71, first_name: 'Maya' }, `/start ${code}`);
      telegram.write({ id: 73, first_name: 'Late' }, '/start a-code-of-yesterday');
      // Looked for by the admin before the reader comes back, which links it all the same.
      expect(await chats()).toEqual(['Admin', 'Secret family group']);
      expect(await listed(maya, mine.id)).toMatchObject({ status: 'active' });
      telegram.write({ id: 71, first_name: 'Maya' }, 'thanks');
      expect(await chats()).toEqual(['Admin', 'Secret family group']);
      // What somebody writes to another bot is for whoever has that one.
      const elsewhere = await call(admin, 'POST', `${SHARED}/telegram/chats`, { token: '999999:another-part' });
      expect(elsewhere.json()).toMatchObject({ chats: expect.arrayContaining([expect.objectContaining({ name: 'Maya' })]) });
    });

    it('looks at a bot thirty times a minute at most, for the list of chats and for a link', async () => {
      const shared = await shareBot();
      const { id } = await made<PersonalChannel>(maya, MINE, own('telegram', shared.id, {}));
      vi.mocked(ctx.app.get(ChannelTestLimiter).take).mockImplementation((_, what) => (what === 'look' ? 5_000 : null));
      telegram.calls.length = 0;
      for (const response of [
        await call(admin, 'POST', `${SHARED}/telegram/chats`, { token: BOT_TOKEN }),
        await call(maya, 'POST', `${MINE}/${id}/telegram-link/check`),
      ]) {
        expect({ status: response.statusCode, ...response.json() }).toMatchObject({
          status: 429,
          errorCode: 'TEST_LIMIT_REACHED',
          errorMeta: { limit: 30 },
        });
      }
      expect(telegram.calls).toEqual([]);
    });

    it('refuses a chat id a reader sends for the bot of the admin, wherever they send it', async () => {
      const shared = await shareBot();
      const { id } = await made<PersonalChannel>(maya, MINE, own('telegram', shared.id, {}));
      const input = { chatId: '-5' };
      for (const response of [
        await call(maya, 'POST', MINE, own('telegram', shared.id, input)),
        await call(maya, 'PATCH', `${MINE}/${id}`, { telegram: input }),
        await call(maya, 'POST', `${MINE}/test`, { service: 'telegram', channelId: id, telegram: input }),
        await call(maya, 'POST', `${MINE}/test`, { service: 'telegram', sharedChannelId: shared.id, telegram: input }),
      ]) {
        expect(response.json()).toMatchObject({ errorCode: 'CHANNEL_INVALID', errorMeta: { field: 'chatId' } });
      }
    });

    it('links two readers who press Start at the same moment, each to their own chat', async () => {
      const shared = await shareBot();
      const [mine, theirs] = [
        await made<PersonalChannel>(maya, MINE, own('telegram', shared.id, {})),
        await made<PersonalChannel>(tom, MINE, own('telegram', shared.id, {})),
      ];
      expect(mine).toMatchObject({ status: 'unconfirmed', confirmed: false, readerPart: { telegram: { chat: null } } });
      expect(await check(maya, mine.id)).toMatchObject({ found: false, channel: { status: 'unconfirmed' } });
      const [toMaya, toTom] = await Promise.all([link(maya, mine.id), link(tom, theirs.id)]);
      telegram.write({ id: 71, first_name: 'Maya' }, `/start ${codeOf(toMaya)}`);
      telegram.write({ id: 72, first_name: 'Tom' }, `/start ${codeOf(toTom)}`);

      const [hers, his] = await Promise.all([check(maya, mine.id), check(tom, theirs.id)]);
      expect(hers).toMatchObject({
        found: true,
        channel: { status: 'active', readerPart: { telegram: { chat: { name: 'Maya', kind: 'private' } } } },
      });
      expect(his).toMatchObject({ found: true, channel: { status: 'active', readerPart: { telegram: { chat: { name: 'Tom', kind: 'private' } } } } });

      telegram.calls.length = 0;
      await happens(maya, tom);
      const sent = telegram.calls.filter(({ method }) => method === 'sendMessage').map(({ params }) => params.chat_id);
      expect(sent.sort()).toEqual(['71', '72']);
      // Nothing of the bot is kept with the reader's channel.
      expect((await stored(mine.id)).config).toEqual({ chat: { id: '71', name: 'Maya', kind: 'private' } });
    });

    it('finds both also when two servers read the same bot', async () => {
      const shared = await shareBot();
      const [mine, theirs] = [
        await made<PersonalChannel>(maya, MINE, own('telegram', shared.id, {})),
        await made<PersonalChannel>(tom, MINE, own('telegram', shared.id, {})),
      ];
      const [toMaya, toTom] = [await link(maya, mine.id), await link(tom, theirs.id)];
      for (let index = 0; index < 100; index += 1) telegram.write({ id: 500 }, 'hello');
      telegram.write({ id: 71, first_name: 'Maya' }, `/start ${codeOf(toMaya)}`);
      telegram.write({ id: 72, first_name: 'Tom' }, `/start ${codeOf(toTom)}`);
      const get = <T>(type: new (...given: never[]) => T) => ctx.app.get(type as never) as T;
      const other = new TelegramUpdates(
        telegram.api,
        get(ChannelCodeRepository),
        get(NotificationChannelRepository),
        get(ChannelSecretsService),
        get(ChannelSignals),
        () => new Date(),
      );
      const [, hers, his] = await Promise.all([other.read({ botId: '123456', token: BOT_TOKEN }), check(maya, mine.id), check(tom, theirs.id)]);
      expect([hers.found, his.found]).toEqual([true, true]);
      expect([hers.channel.status, his.channel.status]).toEqual(['active', 'active']);
    });

    it('takes a link once, from its reader’s channel, and for fifteen minutes', async () => {
      const shared = await shareBot();
      const { id } = await made<PersonalChannel>(maya, MINE, own('telegram', shared.id, {}));
      for (const session of [tom, admin]) {
        expect((await call(session, 'POST', `${MINE}/${id}/telegram-link`)).statusCode).toBe(404);
        expect((await call(session, 'POST', `${MINE}/${id}/telegram-link/check`)).statusCode).toBe(404);
      }
      const old = codeOf(await link(maya, id));
      expect(JSON.stringify(await ctx.db.select().from(schema.notificationChannelCodes))).not.toContain(old);
      await ctx.db.update(schema.notificationChannelCodes).set({ expiresAt: new Date(Date.now() - 1) });
      telegram.write({ id: 66, first_name: 'Late' }, `/start ${old}`);
      expect(await check(maya, id)).toMatchObject({ found: false });

      const code = codeOf(await link(maya, id));
      telegram.write({ id: 71, first_name: 'Maya' }, `/start ${code}`);
      expect(await check(maya, id)).toMatchObject({ found: true });
      telegram.write({ id: 66, first_name: 'Thief' }, `/start ${code}`);
      expect(await check(maya, id)).toMatchObject({ channel: { readerPart: { telegram: { chat: { name: 'Maya' } } } } });

      // Another chat for the same channel: the old one stays until the new one is found.
      const next = codeOf(await link(maya, id));
      expect(await check(maya, id)).toMatchObject({ found: false, channel: { status: 'active' } });
      telegram.write({ id: 73, first_name: 'Maya’s tablet' }, `/start ${next}`);
      expect(await check(maya, id)).toMatchObject({ found: true, channel: { readerPart: { telegram: { chat: { name: 'Maya’s tablet' } } } } });
    });

    it('uses up the other open links of a channel with the first', async () => {
      const shared = await shareBot();
      const [mine, theirs] = [
        await made<PersonalChannel>(maya, MINE, own('telegram', shared.id, {})),
        await made<PersonalChannel>(tom, MINE, own('telegram', shared.id, {})),
      ];
      const [passedOn, used, toTom] = [await link(maya, mine.id), await link(maya, mine.id), await link(tom, theirs.id)].map(codeOf);
      telegram.write({ id: 71, first_name: 'Maya' }, `/start ${used}`);
      expect(await check(maya, mine.id)).toMatchObject({ found: true });
      telegram.write({ id: 66, first_name: 'Somebody' }, `/start ${passedOn}`);
      telegram.write({ id: 72, first_name: 'Tom' }, `/start ${toTom}`);
      await call(admin, 'POST', `${SHARED}/telegram/chats`, { channelId: shared.id });
      expect(await listed(maya, mine.id)).toMatchObject({ readerPart: { telegram: { chat: { name: 'Maya' } } } });
      expect(await listed(tom, theirs.id)).toMatchObject({ status: 'active', readerPart: { telegram: { chat: { name: 'Tom' } } } });
    });

    it('links the others when the database does not take one', async () => {
      const shared = await shareBot();
      const [mine, theirs] = [
        await made<PersonalChannel>(maya, MINE, own('telegram', shared.id, {})),
        await made<PersonalChannel>(tom, MINE, own('telegram', shared.id, {})),
      ];
      const toMaya = codeOf(await link(maya, mine.id));
      telegram.write({ id: 71, first_name: 'May\u0000a' }, `/start ${toMaya}`);
      telegram.write({ id: 72, first_name: 'Tom' }, `/start ${codeOf(await link(tom, theirs.id))}`);
      expect(await check(tom, theirs.id)).toMatchObject({ found: true });
      expect(await check(maya, mine.id)).toMatchObject({ found: false, channel: { status: 'unconfirmed' } });
      telegram.updates.length = 0;
      telegram.write({ id: 71, first_name: 'Maya' }, `/start ${toMaya}`);
      expect(await check(maya, mine.id)).toMatchObject({ found: true });
    });

    it('counts a code once, however many servers find it, and for the bot it was made for', async () => {
      const shared = await shareBot();
      const { id } = await made<PersonalChannel>(maya, MINE, own('telegram', shared.id, {}));
      const code = codeOf(await link(maya, id));
      const codes = ctx.app.get(ChannelCodeRepository);
      const hash = await ctx.app.get(ChannelSecretsService).fingerprint('telegram', code);
      expect(await codes.findOpenLinks([hash], '999999', new Date())).toEqual([]);
      const [open] = await codes.findOpenLinks([hash], '123456', new Date());
      expect(open).toMatchObject({ userId: maya.userId, channelId: id });
      const used = await Promise.all([1, 2, 3].map(() => ctx.db.transaction((tx) => codes.useLink(tx, open.id, id, new Date()))));
      expect(used.filter(Boolean)).toHaveLength(1);
      expect(await codes.findOpenLinks([hash], '123456', new Date())).toEqual([]);
    });

    it('says when the bot is read by something else, and when Telegram is away', async () => {
      const shared = await shareBot();
      const { id } = await made<PersonalChannel>(maya, MINE, own('telegram', shared.id, {}));
      telegram.webhookElsewhere = true;
      for (const response of [
        await call(maya, 'POST', `${MINE}/${id}/telegram-link/check`),
        await call(admin, 'POST', `${SHARED}/telegram/chats`, { token: BOT_TOKEN }),
      ]) {
        expect({ status: response.statusCode, ...response.json() }).toMatchObject({ status: 409, errorCode: 'BOT_IN_USE' });
      }
      telegram.webhookElsewhere = false;
      telegram.refusals.push(500);
      const away = await call(maya, 'POST', `${MINE}/${id}/telegram-link/check`);
      expect({ status: away.statusCode, ...away.json() }).toMatchObject({ status: 409, errorCode: 'SERVICE_UNREACHABLE' });
    });

    it('keeps the new id of a group that grew, and never what belongs to the admin', async () => {
      const shared = await made<SharedChannel>(admin, SHARED, {
        service: 'telegram',
        name: 'Our bot',
        events: NOTHING,
        telegram: { token: BOT_TOKEN, chatId: '-5' },
        openToReaders: true,
      });
      const { id } = await made<PersonalChannel>(maya, MINE, own('telegram', shared.id, {}));
      telegram.write({ id: 71, first_name: 'Maya' }, `/start ${codeOf(await link(maya, id))}`);
      await check(maya, id);
      telegram.migrated.set('71', '-10071');
      await happens(maya);
      expect((await stored(id)).config).toEqual({ chat: { id: '-10071', name: 'Maya', kind: 'private' } });
      expect(await deliveriesOf(id)).toEqual([expect.objectContaining({ status: 'delivered' })]);
    });

    it('gives thirty links a day', async () => {
      const shared = await shareBot();
      const { id } = await made<PersonalChannel>(maya, MINE, own('telegram', shared.id, {}));
      const asked = await Promise.all(Array.from({ length: 33 }, () => call(maya, 'POST', `${MINE}/${id}/telegram-link`)));
      expect(asked.filter(({ statusCode }) => statusCode === 201)).toHaveLength(30);
      expect(asked.find(({ statusCode }) => statusCode === 429)?.json()).toMatchObject({ errorCode: 'CODE_LIMIT_REACHED' });
    });
  });

  describe('keys of others', () => {
    let service!: Receiver;

    beforeEach(async () => {
      service = await startReceiver(respond(200, '{"status":1}'));
      const http = ctx.app.get(ChannelHttp);
      const request = http.request.bind(http);
      vi.spyOn(http, 'request').mockImplementation((url, init) => request(`${service.url}${new URL(url).pathname}`, { ...init, allowPrivate: true }));
    });
    afterEach(() => service.close());

    const bodies = () => service.requests.map(({ body }) => JSON.parse(body.toString()) as Record<string, string>);

    it('sends to a reader with their user key and the token of the admin, and a wrong key stops only that reader', async () => {
      const shared = await made<SharedChannel>(admin, SHARED, {
        service: 'pushover',
        name: 'Pushover',
        events: NOTHING,
        pushover: { applicationToken: APP_TOKEN, userKey: 'u'.repeat(30) },
        openToReaders: true,
      });
      const mine = await made<PersonalChannel>(maya, MINE, own('pushover', shared.id, { userKey: 'm'.repeat(30) }));
      const theirs = await made<PersonalChannel>(tom, MINE, own('pushover', shared.id, { userKey: 't'.repeat(30) }));
      expect(mine).toMatchObject({ status: 'active', readerPart: { pushover: { hasSecret: true } } });
      const taken = await call(maya, 'PATCH', `${MINE}/${mine.id}`, { pushover: { applicationToken: APP_TOKEN } });
      expect(taken.json()).toMatchObject({ errorCode: 'CHANNEL_INVALID', errorMeta: { field: 'applicationToken' } });

      service.answers.splice(0, 1, (response, { body }) =>
        body.toString().includes('m'.repeat(30))
          ? respond(400, '{"user":"invalid","errors":["user identifier is invalid"],"status":0}')(response, null as never)
          : respond(200, '{"status":1}')(response, null as never),
      );
      await happens(maya, tom);
      expect(
        bodies()
          .map(({ token, user }) => [token, user])
          .sort(),
      ).toEqual([
        [APP_TOKEN, 'm'.repeat(30)],
        [APP_TOKEN, 't'.repeat(30)],
      ]);
      expect(await listed(maya, mine.id)).toMatchObject({ status: 'paused', pauseReason: 'recipient_refused' });
      expect(await listed(tom, theirs.id)).toMatchObject({ status: 'active' });
      expect(await stored(shared.id)).toMatchObject({ status: 'active' });
    });

    it('sends to the Apprise key of a reader, and refuses the one of the admin', async () => {
      const shared = await made<SharedChannel>(admin, SHARED, {
        service: 'apprise',
        name: 'Apprise',
        events: NOTHING,
        apprise: { server: 'http://10.0.0.5:8000', key: 'never-shown-admin', tags: 'admins', username: 'sam', password: 'never-shown-pw' },
        openToReaders: true,
      });
      for (const [input, errorCode, field] of [
        [{ key: 'never-shown-admin' }, 'DESTINATION_TAKEN', 'key'],
        [{ key: 'maya', server: 'https://evil.example.com' }, 'CHANNEL_INVALID', 'server'],
        [{ key: 'maya', tags: 'admins' }, 'CHANNEL_INVALID', 'tags'],
      ] as const) {
        const refused = await call(maya, 'POST', MINE, own('apprise', shared.id, input));
        expect(refused.json()).toMatchObject({ errorCode, errorMeta: { field } });
      }
      await made(maya, MINE, own('apprise', shared.id, { key: 'maya' }));
      await happens(maya);
      expect(service.requests.map(({ path }) => path)).toEqual(['/notify/maya']);
      expect(service.requests[0].headers.authorization).toBe(`Basic ${Buffer.from('sam:never-shown-pw').toString('base64')}`);
      expect(bodies()[0]).toMatchObject({ tag: 'all', type: 'success' });
    });
  });

  it('has told no reader anything that is the admin’s, in any answer so far', () => {
    expect(answers.length).toBeGreaterThan(100);
    const all = answers.join('\n');
    for (const secret of [BOT_TOKEN, 'never-shown', APP_TOKEN, 'admin@example.com', 'Secret family group', '10.0.0.5', '127.0.0.1', '"-5"']) {
      expect(all).not.toContain(secret);
    }
  });
});
