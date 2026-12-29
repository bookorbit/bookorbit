import { createECDH } from 'crypto';

import { ChannelHttp } from '../channel-http';
import { CHANNEL_PLACES } from '../notification-delivery.repository';
import { startBrowser, readSignature } from '../testing/browser';
import { outgoing } from '../testing/outgoing';
import { problem } from '../testing/problem';
import { respond, startReceiver, type Receiver } from '../testing/receiver';
import { RedirectedHttp } from '../testing/redirected-http';
import { WebPushAdapter, alertPayload, deviceDestination } from './web-push.adapter';

const curve = createECDH('prime256v1');
const PAIR = { publicKey: curve.generateKeys('base64url'), privateKey: curve.getPrivateKey('base64url') };
const ENDPOINT = 'https://push.example.com/send/abc-secret-123';
const APP_URL = 'https://books.example.com';
const signal = () => AbortSignal.timeout(5_000);

describe('WebPushAdapter', () => {
  const browser = startBrowser();
  let receiver: Receiver;
  let http: RedirectedHttp;
  const make = ({ appUrl = APP_URL, pair = PAIR as typeof PAIR | null, via = http as ChannelHttp } = {}) =>
    new WebPushAdapter(via, { find: () => Promise.resolve(pair) } as never, { appUrl } as never);
  const target = (overrides: object = {}) => ({
    config: { serverKey: PAIR.publicKey, installed: false, mobile: false },
    secrets: { endpoint: ENDPOINT, ...browser.keys },
    // As for an admin, who may call the home network with any other service.
    allowPrivate: true,
    ...overrides,
  });

  beforeEach(async () => {
    receiver = await startReceiver(respond(201));
    http = new RedirectedHttp(() => receiver.url);
  });
  afterEach(() => receiver.close());

  it('sends a message only the browser can read, signed with the key of the server', async () => {
    await expect(make().send(target(), outgoing(), signal())).resolves.toEqual({ kind: 'delivered', status: 201 });

    expect(http.urls).toEqual([ENDPOINT]);
    const [{ body, headers }] = receiver.requests;
    expect(body.toString('latin1')).not.toContain('Dune');
    expect(JSON.parse(browser.read(body))).toEqual({
      id: outgoing().id,
      title: outgoing().message.title,
      body: outgoing().message.lines.join('\n'),
      path: '/requests/214?tab=all',
      lang: 'en',
      dir: 'ltr',
    });
    expect(() => startBrowser().read(body)).toThrow();
    expect(headers).toMatchObject({
      'content-encoding': 'aes128gcm',
      'content-length': String(body.length),
      ttl: '86400',
      topic: '11111111111141118111111111111111',
    });
  });

  it('leaves half of the places to others, since one push service reaches nearly all browsers', () => {
    expect(make().places).toBeLessThanOrEqual(CHANNEL_PLACES / 2);
  });

  it('names the address of the server as the contact, for a day at most', async () => {
    await make({ appUrl: `${APP_URL}/` }).send(target(), outgoing(), signal());

    const { key, claims } = readSignature(receiver.requests[0].headers.authorization);
    expect(key).toBe(PAIR.publicKey);
    expect(claims).toMatchObject({ aud: 'https://push.example.com', sub: APP_URL });
    const hoursLeft = (claims.exp * 1000 - Date.now()) / 3_600_000;
    expect(hoursLeft).toBeGreaterThan(1);
    expect(hoursLeft).toBeLessThanOrEqual(24);
  });

  describe('the size of a message', () => {
    const titled = (title: string, text: string) => outgoing({ message: { ...outgoing().message, title, lines: [text] } });
    const room = 3993 - Buffer.byteLength(alertPayload(titled('', '')));

    it('fills 4,096 bytes, which is all a push service takes', async () => {
      const text = 'x'.repeat(room - 1);
      await make().send(target(), titled('T', text), signal());
      const [{ body }] = receiver.requests;
      expect(Buffer.byteLength(browser.read(body))).toBe(3993);
      expect(body.length).toBe(4096);
      expect(JSON.parse(browser.read(body))).toMatchObject({ title: 'T', body: text });
    });

    it.each([
      ['a letter too much', 'T', 'x'.repeat(room)],
      ['signs that JSON writes longer', 'T', '"\\\n\u0001'.repeat(2000)],
      ['letters of several bytes', 'T', '書'.repeat(3000)],
      ['families that must not be torn apart', 'T', '👩‍👩‍👧'.repeat(500)],
      ['a title without end', '書'.repeat(5000), 'x'.repeat(5000)],
    ])('cuts the text, never the link: %s', (_, title, text) => {
      const payload = alertPayload(titled(title, text));
      const { title: shownTitle, body, path } = JSON.parse(payload) as { title: string; body: string; path: string };
      expect(Buffer.byteLength(payload)).toBeLessThanOrEqual(3993);
      expect(Buffer.byteLength(payload)).toBeGreaterThan(3993 - 30);
      expect(path).toBe('/requests/214?tab=all');
      expect(body).toMatch(/…$/u);
      expect(text.startsWith(body.slice(0, -1).trimEnd())).toBe(true);
      expect(body.slice(0, -1)).not.toMatch(/\p{Surrogate}|\u200d$/u);
      expect(shownTitle === title || shownTitle.endsWith('…')).toBe(true);
    });

    it('opens the start page rather than half of a path that leaves no room', () => {
      const payload = alertPayload(outgoing({ link: `${APP_URL}/${'書'.repeat(2000)}` }));
      expect(JSON.parse(payload)).toMatchObject({ path: '/', title: outgoing().message.title });
    });
  });

  it.each([
    [404, { kind: 'gone' }],
    [410, { kind: 'gone' }],
    [413, { kind: 'rejected', code: 'too_large', status: 413 }],
    [400, { kind: 'rejected', code: 'bad_request', status: 400 }],
    [403, { kind: 'retry', code: 'forbidden', status: 403 }],
    [500, { kind: 'retry', code: 'server_error', status: 500 }],
    [301, { kind: 'retry', code: 'redirected', status: 301 }],
    [429, { kind: 'wait', code: 'rate_limited', status: 429, afterMs: 90_000 }],
    [406, { kind: 'wait', code: 'rate_limited', status: 406, afterMs: 90_000 }],
  ])('takes %i for what it means', async (status, result) => {
    receiver.answers.splice(0, 1, respond(status, '', { 'Retry-After': '90' }));
    await expect(make().send(target(), outgoing(), signal())).resolves.toEqual(result);
  });

  it('asks a browser with the key of another server to come back, and sends nothing', async () => {
    const other = target({ config: { serverKey: 'B'.repeat(87), installed: false, mobile: false } });
    await expect(make().send(other, outgoing(), signal())).resolves.toEqual({ kind: 'pause', code: 'secret_unreadable' });
    await expect(make({ pair: null }).send(target(), outgoing(), signal())).resolves.toEqual({ kind: 'retry', code: 'secret_unreadable' });
    expect(receiver.requests).toEqual([]);
  });

  it.each(['http://books.example.com', 'https://localhost:3000', 'http://192.168.1.20:3000', '', 'nonsense'])(
    'has no contact to give with %j as its own address, and sends nothing',
    async (appUrl) => {
      const adapter = make({ appUrl });
      expect(adapter.contact).toBeNull();
      await expect(adapter.send(target(), outgoing({ link: null }), signal())).resolves.toEqual({ kind: 'pause', code: 'no_https' });
      expect(receiver.requests).toEqual([]);
    },
  );

  it.each(['https://127.0.0.1:9/send', 'https://192.168.1.5/send', 'https://[::1]/send', 'https://169.254.169.254/send'])(
    'never calls %s, not even for an admin',
    async (endpoint) => {
      const adapter = make({ via: new ChannelHttp() });
      await expect(adapter.send(target({ secrets: { endpoint, ...browser.keys } }), outgoing(), signal())).resolves.toEqual({
        kind: 'retry',
        code: 'private_address',
      });
    },
  );

  it('shows nothing of where it sends to', () => {
    const { config, secrets } = target();
    expect(JSON.stringify(make().view({ config, secrets }))).toBe('{"web_push":{"installed":false,"mobile":false,"thisDevice":false}}');
    expect(make().host()).toBeNull();
  });

  it('is not set up by a form', () => {
    expect(() => make().configure()).toThrow(expect.objectContaining({ response: expect.objectContaining({ errorCode: 'SERVICE_UNAVAILABLE' }) }));
  });
});

describe('deviceDestination', () => {
  const { keys } = startBrowser();
  const input = { endpoint: ENDPOINT, keys, serverKey: PAIR.publicKey };

  it('keeps the address and the keys secret, and the rest to be shown', () => {
    expect(deviceDestination({ ...input, installed: true })).toEqual({
      config: { serverKey: PAIR.publicKey, installed: true, mobile: false },
      secrets: { endpoint: ENDPOINT, ...keys },
    });
  });

  it.each([
    'http://push.example.com/a',
    'https://user:pass@push.example.com/a',
    'push.example.com',
    '',
    `https://push.example.com/${'a'.repeat(2048)}`,
  ])('refuses %s as an address', async (endpoint) => {
    await expect(problem(() => deviceDestination({ ...input, endpoint }))).resolves.toBe('CHANNEL_INVALID endpoint');
  });

  it('refuses a key that is no point on the curve, which would only be found out when sending', async () => {
    const p256dh = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 7)]).toString('base64url');
    await expect(problem(() => deviceDestination({ ...input, keys: { ...keys, p256dh } }))).resolves.toBe('CHANNEL_INVALID keys');
  });
});
