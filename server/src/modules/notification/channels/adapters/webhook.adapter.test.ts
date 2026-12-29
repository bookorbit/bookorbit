import { createHmac, randomBytes } from 'crypto';
import {
  CHANNEL_REACH,
  CHANNEL_TEST_EVENT,
  channelWebhookFields,
  type ChannelEvent,
  type ChannelFacts,
  type WebhookChannelInput,
} from '@bookorbit/types';

import type { InvalidDestinationError } from '../channel-adapter';
import { ChannelHttp } from '../channel-http';
import { outgoing } from '../testing/outgoing';
import { called, problem } from '../testing/problem';
import { respond, startReceiver, type ReceivedRequest, type Receiver } from '../testing/receiver';
import { WebhookAdapter, type WebhookConfig, type WebhookSecrets } from './webhook.adapter';

const adapter = new WebhookAdapter(new ChannelHttp());
const key = randomBytes(32);
const signingSecret = `whsec_${key.toString('base64')}`;
const signal = () => AbortSignal.timeout(5_000);

const configure = (webhook: WebhookChannelInput, saved: { config: WebhookConfig; secrets: WebhookSecrets | null } | null = null) =>
  called(() => adapter.configure({ webhook }, saved));

/** As a receiver would check it, written from the Standard Webhooks text and not from the adapter. */
function signatureIsValid({ headers, body }: ReceivedRequest, secret: Buffer): boolean {
  const signed = `${String(headers['webhook-id'])}.${String(headers['webhook-timestamp'])}.${body.toString('utf8')}`;
  return headers['webhook-signature'] === `v1,${createHmac('sha256', secret).update(signed, 'utf8').digest('base64')}`;
}

let receiver: Receiver;
beforeEach(async () => {
  receiver = await startReceiver(respond(204));
});
afterEach(() => receiver.close());

const target = async (secrets: Partial<WebhookSecrets> = {}) => {
  const { config, secrets: configured } = await configure({ url: `${receiver.url}/hook`, signingSecret });
  return { config, secrets: { ...configured, ...secrets }, allowPrivate: true };
};

describe('WebhookAdapter.send', () => {
  it('sends the documented body with a signature a receiver can check', async () => {
    const message = outgoing();
    await expect(adapter.send(await target(), message, signal())).resolves.toEqual({ kind: 'delivered', status: 204 });

    const [request] = receiver.requests;
    expect(request.headers['content-type']).toBe('application/json');
    expect(request.headers['webhook-id']).toBe(message.id);
    expect(Math.abs(Number(request.headers['webhook-timestamp']) - Date.now() / 1000)).toBeLessThan(5);
    expect(signatureIsValid(request, key)).toBe(true);
    expect(signatureIsValid({ ...request, body: Buffer.concat([request.body, Buffer.from(' ')]) }, key)).toBe(false);
    expect(JSON.parse(request.body.toString())).toEqual({
      type: 'book_request.failed',
      timestamp: '2026-12-27T12:00:00Z',
      data: {
        request: { id: 214, status: 'failed', formats: ['ebook'] },
        book: { title: 'Dune', author: 'Frank Herbert' },
        requestedBy: 'Reader',
        reason: 'timeout',
        url: 'https://books.example.com/requests/214?tab=all',
      },
    });
  });

  it('keeps the id over a retry, so that a receiver can tell it is the same message', async () => {
    receiver.answers.splice(0, 1, respond(503), respond(200));
    const message = outgoing();
    await expect(adapter.send(await target(), message, signal())).resolves.toMatchObject({ kind: 'retry', code: 'server_error' });
    await expect(adapter.send(await target(), message, signal())).resolves.toMatchObject({ kind: 'delivered' });

    const [first, second] = receiver.requests;
    expect(second.headers['webhook-id']).toBe(first.headers['webhook-id']);
    expect(second.body.equals(first.body)).toBe(true);
    expect(signatureIsValid(second, key)).toBe(true);
  });

  it('sends its own headers along, but none that would replace one of BookOrbit', async () => {
    const headers = [
      { name: 'Authorization', value: 'Bearer abc' },
      { name: 'Webhook-Id', value: 'forged' },
      { name: 'content-type', value: 'text/plain' },
    ];
    await adapter.send(await target({ headers }), outgoing(), signal());

    const [request] = receiver.requests;
    expect(request.headers.authorization).toBe('Bearer abc');
    expect(request.headers['webhook-id']).toBe(outgoing().id);
    expect(request.headers['content-type']).toBe('application/json');
    expect(signatureIsValid(request, key)).toBe(true);
  });

  it('sends a test that says so, and null where no link can be made', async () => {
    await adapter.send(await target(), outgoing({ event: CHANNEL_TEST_EVENT, facts: [], link: null }), signal());
    expect(JSON.parse(receiver.requests[0].body.toString())).toEqual({ type: 'test', timestamp: '2026-12-27T12:00:00Z', data: { url: null } });
  });

  describe('with a body of its own', () => {
    const own = async (bodyTemplate: string) => ({ ...(await target()), config: { host: 'x', headerNames: [], bodyTemplate } });

    it('sends that one, and signs exactly what it sends', async () => {
      await expect(adapter.send(await own('{ "text": "{{title}}: {{book.title}}",\n"link":"{{url}}" }'), outgoing(), signal())).resolves.toEqual({
        kind: 'delivered',
        status: 204,
      });
      const [request] = receiver.requests;
      expect(request.body.toString()).toBe(
        `{ "text": "${outgoing().message.title}: Dune",\n"link":"https://books.example.com/requests/214?tab=all" }`,
      );
      expect(request.headers['content-type']).toBe('application/json');
      expect(signatureIsValid(request, key)).toBe(true);
    });

    it('does not send what grew too large, and does not blame the receiver', async () => {
      const long = outgoing({ facts: [{ book: { title: 'ä'.repeat(500) } }] });
      await expect(adapter.send(await own(`"${'{{book.title}}'.repeat(100)}"`), long, signal())).resolves.toEqual({
        kind: 'rejected',
        code: 'body_unusable',
        uncounted: true,
      });
      expect(receiver.requests).toEqual([]);
    });

    it('does not send a body that is none, as an edited database may hold one', async () => {
      await expect(adapter.send(await own('{{title}}'), outgoing(), signal())).resolves.toEqual({ kind: 'rejected', code: 'body_unusable' });
      expect(receiver.requests).toEqual([]);
    });
  });

  /** Every event a channel can hear of carries what the public table says, and nothing that is not in it. */
  it.each((Object.keys(CHANNEL_REACH) as ChannelEvent[]).filter((event) => CHANNEL_REACH[event] !== 'nowhere'))(
    'sends for %s only what the table has',
    async (event) => {
      const everything: ChannelFacts = {
        request: { id: 1, status: 'pending', formats: ['ebook'] },
        book: { id: 2, title: 'Dune', author: null },
        bookId: 2,
        requestedBy: 'Reader',
        note: 'A note',
        reason: 'timeout',
        library: { id: 3, name: 'Fiction' },
        books: [{ id: 2, title: 'Dune' }],
        kind: 'book-refresh-metadata',
        key: 'books_finished_1',
        name: 'Ink Initiate',
        ...Object.fromEntries(
          ['count', 'added', 'updated', 'missing', 'removed', 'done', 'total', 'succeeded', 'failed', 'skipped', 'filed', 'held'].map((name) => [
            name,
            1,
          ]),
        ),
        ...Object.fromEntries(['attached', 'choose', 'waiting', 'refused', 'matched', 'unresolved'].map((name) => [name, 1])),
        moved: true,
        cover: { bookId: 2, url: 'https://covers.example.com/a.jpg' },
        path: '/book/2',
      };
      await adapter.send(await target(), outgoing({ event, facts: [everything], message: outgoing().message }), signal());

      const body = JSON.parse(receiver.requests[0].body.toString()) as { type: string; data: Record<string, unknown> };
      expect(body.type).toMatch(/^[a-z_]+\.[a-z_]+$/);
      expect(Object.keys(body.data).sort()).toEqual([...channelWebhookFields(event), 'url'].sort());
    },
  );
});

describe('WebhookAdapter.configure', () => {
  const saved = async () => {
    const { config, secrets } = await configure({
      url: 'https://hooks.example.com/a/b?key=1',
      signingSecret,
      headers: [{ name: 'Authorization', value: 'Bearer abc' }],
    });
    return { config, secrets };
  };

  it('keeps the address and the secrets apart from what may be shown', async () => {
    const { config, secrets, changed } = await configure({
      url: ' https://hooks.example.com/a/b?key=1 ',
      signingSecret,
      headers: [{ name: 'Authorization', value: 'Bearer abc' }],
    });
    expect(changed).toBe(true);
    expect(config).toEqual({ host: 'hooks.example.com', headerNames: ['Authorization'] });
    expect(JSON.stringify(adapter.view({ config, secrets }))).toBe(
      '{"webhook":{"host":"hooks.example.com","headerNames":["Authorization"],"hasSecret":true,"bodyTemplate":null}}',
    );
    expect(adapter.view({ config, secrets: null })).toMatchObject({ webhook: { hasSecret: false } });
  });

  it('changes nothing when a form sends back what it was shown', async () => {
    const { secrets, changed } = await configure({ headers: [{ name: 'authorization' }] }, await saved());
    expect(secrets).toMatchObject({ url: 'https://hooks.example.com/a/b?key=1', signingSecret });
    expect(secrets.headers[0].value).toBe('Bearer abc');
    expect((await configure({}, await saved())).changed).toBe(false);
    // A header that is only spelled differently is sent differently, so it counts.
    expect(changed).toBe(true);
  });

  it('keeps a body of its own until told otherwise, and null goes back to the standard one', async () => {
    const before = await saved();
    const bodyTemplate = '{"text":"{{title}}"}';
    const own = await configure({ bodyTemplate }, before);
    expect(own).toMatchObject({ changed: true, config: { bodyTemplate } });
    expect(adapter.view(own)).toMatchObject({ webhook: { bodyTemplate } });
    await expect(configure({}, own)).resolves.toMatchObject({ changed: false, config: { bodyTemplate } });

    const standard = await configure({ bodyTemplate: null }, own);
    expect(standard.changed).toBe(true);
    expect(standard.config).not.toHaveProperty('bodyTemplate');
    expect((await configure({ bodyTemplate: null }, before)).changed).toBe(false);
  });

  it('says where a body is wrong', async () => {
    const refusal = async (bodyTemplate: string) =>
      (await configure({ bodyTemplate }, await saved()).catch((error: InvalidDestinationError) => error)) as InvalidDestinationError;
    await expect(refusal('{\n "a": "{{book.titel}}"}')).resolves.toMatchObject({
      errorCode: 'CHANNEL_INVALID',
      field: 'bodyTemplate',
      place: { reason: 'unknown_variable', line: 2, column: 8, variable: 'book.titel' },
    });
    expect((await refusal('{"a": 1,}')).place).toEqual({ reason: 'not_json', line: 1, column: 9 });
    expect((await refusal('')).place).toMatchObject({ reason: 'empty' });
  });

  it('uses a saved secret only with the address it was saved for', async () => {
    const elsewhere = 'https://hooks.example.com/another';
    const before = await saved();
    await expect(problem(() => configure({ url: elsewhere }, before))).resolves.toBe('SECRET_REQUIRED signingSecret');
    await expect(problem(() => configure({ url: elsewhere, signingSecret }, before))).resolves.toBe('SECRET_REQUIRED headers');
    await expect(problem(() => configure({ url: elsewhere, signingSecret, headers: [{ name: 'Authorization' }] }, before))).resolves.toBe(
      'SECRET_REQUIRED headers',
    );
    await expect(problem(() => configure({ url: elsewhere, signingSecret, headers: [] }, before))).resolves.toBeNull();
  });

  it('asks for all of it again once the saved secrets cannot be read', async () => {
    const lost = { ...(await saved()), secrets: null };
    await expect(problem(() => configure({}, lost))).resolves.toBe('SECRET_REQUIRED url');
    await expect(problem(() => configure({ url: 'https://hooks.example.com/a' }, lost))).resolves.toBe('SECRET_REQUIRED signingSecret');
    expect((await configure({ url: 'https://hooks.example.com/a', signingSecret, headers: [] }, lost)).changed).toBe(true);
  });

  it.each([
    [{ url: 'https://example.com' }, 'CHANNEL_INVALID signingSecret'],
    [{ signingSecret }, 'CHANNEL_INVALID url'],
    [{ url: 'https://example.com', signingSecret: 'secret' }, 'CHANNEL_INVALID signingSecret'],
    [{ url: 'https://example.com', signingSecret: `whsec_${Buffer.alloc(23).toString('base64')}` }, 'CHANNEL_INVALID signingSecret'],
    [{ url: 'https://example.com', signingSecret: `whsec_${Buffer.alloc(65).toString('base64')}` }, 'CHANNEL_INVALID signingSecret'],
    [{ url: 'http://169.254.169.254/x', signingSecret }, 'ADDRESS_NOT_ALLOWED url'],
    [{ url: 'https://example.com', signingSecret, headers: [{ name: 'Host', value: 'a' }] }, 'CHANNEL_INVALID headers'],
    [{ url: 'https://example.com', signingSecret, headers: [{ name: 'Webhook-Signature', value: 'a' }] }, 'CHANNEL_INVALID headers'],
    // `fetch` throws on these, so nothing would ever arrive.
    [{ url: 'https://example.com', signingSecret, headers: [{ name: 'Expect', value: '100-continue' }] }, 'CHANNEL_INVALID headers'],
    [{ url: 'https://example.com', signingSecret, headers: [{ name: 'Keep-Alive', value: 'timeout=5' }] }, 'CHANNEL_INVALID headers'],
    [{ url: 'https://example.com', signingSecret, headers: [{ name: 'Upgrade', value: 'h2c' }] }, 'CHANNEL_INVALID headers'],
    [{ url: 'https://example.com', signingSecret, headers: [{ name: 'X', value: 'a\r\nHost: b' }] }, 'CHANNEL_INVALID headers'],
    [{ url: 'https://example.com', signingSecret, headers: [{ name: 'X: Y', value: 'a' }] }, 'CHANNEL_INVALID headers'],
    [{ url: 'https://example.com', signingSecret, headers: [{ name: 'X' }] }, 'CHANNEL_INVALID headers'],
    [
      {
        url: 'https://example.com',
        signingSecret,
        headers: [
          { name: 'X', value: 'a' },
          { name: 'x', value: 'b' },
        ],
      },
      'CHANNEL_INVALID headers',
    ],
    [
      { url: 'https://example.com', signingSecret, headers: Array.from({ length: 11 }, (_, i) => ({ name: `X-${i}`, value: 'a' })) },
      'CHANNEL_INVALID headers',
    ],
  ])('refuses %j', async (input, expected) => {
    await expect(problem(() => configure(input))).resolves.toBe(expected);
  });

  it('does not repeat a secret in the reason it gives', async () => {
    const refusal = await configure({ url: 'https://example.com', signingSecret: 'my-own-password' }).catch((error: Error) => error);
    expect(refusal).toBeInstanceOf(Error);
    expect(JSON.stringify(refusal) + (refusal as Error).message).not.toContain('my-own-password');
  });

  it('is for programs, which want every event by itself', () => {
    expect(adapter.groups).toBe(false);
  });
});
