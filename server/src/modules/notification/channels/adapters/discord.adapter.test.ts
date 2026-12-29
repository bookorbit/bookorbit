import { NotificationType, type DiscordChannelInput } from '@bookorbit/types';

import { outgoing } from '../testing/outgoing';
import { called, problem } from '../testing/problem';
import { respond, startReceiver, type Receiver } from '../testing/receiver';
import { RedirectedHttp } from '../testing/redirected-http';
import { DiscordAdapter, type DiscordSecrets } from './discord.adapter';

const URL_ = 'https://discord.com/api/webhooks/123/abc_DEF-9';
const picture = { bytes: Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x80]), contentType: 'image/jpeg' as const, fileName: 'cover.jpg' };
const signal = () => AbortSignal.timeout(5_000);

let receiver: Receiver;
let http: RedirectedHttp;
let adapter: DiscordAdapter;
beforeEach(async () => {
  receiver = await startReceiver(respond(200, '{"id":"1"}'));
  http = new RedirectedHttp(() => receiver.url);
  adapter = new DiscordAdapter(http);
});
afterEach(() => receiver.close());

const target = { config: {}, secrets: { url: URL_ }, allowPrivate: true };
interface Payload {
  embeds: { title: string; description?: string; url?: string; color: number; timestamp: string; thumbnail?: { url: string } }[];
  attachments?: { id: number; filename: string }[];
  allowed_mentions: unknown;
}
const payloadOf = ({ body }: { body: Buffer }): Payload => {
  const text = body.toString('latin1');
  const part = /name="payload_json"\r\n\r\n(.*?)\r\n--/s.exec(text)?.[1];
  return JSON.parse(Buffer.from(part ?? text, 'latin1').toString('utf8')) as Payload;
};
const titled = (title: string, lines: string[] = []) => outgoing({ message: { ...outgoing().message, title, lines } });

describe('DiscordAdapter.send', () => {
  it('posts one embed with the link in its title, and asks for an answer', async () => {
    await expect(adapter.send(target, outgoing(), signal())).resolves.toEqual({ kind: 'delivered', status: 200 });

    expect(http.urls).toEqual([`${URL_}?wait=true`]);
    expect(payloadOf(receiver.requests[0])).toEqual({
      embeds: [
        {
          title: outgoing().message.title,
          description: outgoing().message.lines.join('\n'),
          url: 'https://books.example.com/requests/214?tab=all',
          color: 0xd83c3e,
          timestamp: '2026-12-27T12:00:00.123Z',
        },
      ],
      allowed_mentions: { parse: [] },
    });
  });

  it('brings the cover as a file the embed points to', async () => {
    await adapter.send(target, outgoing({ picture, event: NotificationType.BookRequestAvailable }), signal());

    const [request] = receiver.requests;
    expect(request.headers['content-type']).toMatch(/^multipart\/form-data/);
    expect(request.body.includes(picture.bytes)).toBe(true);
    expect(request.body.toString('latin1')).toContain('name="files[0]"; filename="cover.jpg"\r\nContent-Type: image/jpeg');
    const payload = payloadOf(request);
    expect(payload.attachments).toEqual([{ id: 0, filename: 'cover.jpg' }]);
    expect(payload.embeds[0].thumbnail).toEqual({ url: 'attachment://cover.jpg' });
    expect(payload.allowed_mentions).toEqual({ parse: [] });
  });

  it.each([
    ['@everyone', '@everyone'],
    ['<@123> and <#4>', '\\<@123> and \\<#4>'],
    ['_x_ **y** ~~z~~ `q` ||s||', '\\_x\\_ \\*\\*y\\*\\* \\~\\~z\\~\\~ \\`q\\` \\|\\|s\\|\\|'],
    ['[a](https://evil.example.com)', '\\[a\\](https://evil.example.com)'],
    ['C:\\Books', 'C:\\\\Books'],
    ['# One\n- Two\n> Three-Four', '\\# One\n\\- Two\n\\> Three-Four'],
    ['مرحبا 👩‍👩‍👧', 'مرحبا 👩‍👩‍👧'],
  ])('shows %s as it is written', async (written, sent) => {
    await adapter.send(target, titled(written, [written]), signal());
    expect(payloadOf(receiver.requests[0]).embeds[0]).toMatchObject({ title: sent, description: sent });
    expect(payloadOf(receiver.requests[0]).allowed_mentions).toEqual({ parse: [] });
  });

  it('cuts a long title without half an escape or half a character', async () => {
    await adapter.send(target, titled('_'.repeat(400), ['👩‍👩‍👧'.repeat(1_000)]), signal());
    const [{ title, description = '' }] = payloadOf(receiver.requests[0]).embeds;
    expect(title).toBe(`${'\\_'.repeat(127)}…`);
    expect(title.length).toBeLessThanOrEqual(256);
    expect(description.length).toBeLessThanOrEqual(4_096);
    expect(description).toMatch(/^(👩‍👩‍👧)+…$/u);
  });

  it('writes the address as text when it is not taken as a link', async () => {
    receiver.answers.splice(0, 1, respond(400, '{"code":50035,"message":"Invalid Form Body"}'), respond(200, '{}'));
    await expect(adapter.send(target, outgoing(), signal())).resolves.toMatchObject({ kind: 'delivered' });

    const [, again] = receiver.requests;
    const [embed] = payloadOf(again).embeds;
    expect(embed).not.toHaveProperty('url');
    expect(embed.description).toMatch(/\nhttps:\/\/books\.example\.com\/requests\/214\?tab=all$/);
  });

  it('sends the words without a picture that is too big', async () => {
    receiver.answers.splice(0, 1, respond(413, '{"code":40005}'), respond(200, '{}'));
    await expect(adapter.send(target, outgoing({ picture }), signal())).resolves.toMatchObject({ kind: 'delivered' });
    expect(payloadOf(receiver.requests[1])).not.toHaveProperty('attachments');
    expect(payloadOf(receiver.requests[1]).embeds[0]).not.toHaveProperty('thumbnail');
  });

  it('loses no message for a picture that is not taken, and tries the link first', async () => {
    const no = respond(400, '{"code":50035,"message":"Invalid Form Body"}');
    receiver.answers.splice(0, 1, no, no, respond(200, '{}'));
    await expect(adapter.send(target, outgoing({ picture }), signal())).resolves.toMatchObject({ kind: 'delivered' });
    const tried = receiver.requests.map((request) => {
      const { embeds, attachments } = payloadOf(request);
      return [embeds[0].url === undefined ? 'text' : 'link', attachments ? 'picture' : 'none'];
    });
    expect(tried).toEqual([
      ['link', 'picture'],
      ['text', 'picture'],
      ['text', 'none'],
    ]);

    receiver.requests.length = 0;
    receiver.answers.splice(0, receiver.answers.length, no, no, no);
    await expect(adapter.send(target, outgoing({ picture }), signal())).resolves.toEqual({ kind: 'rejected', code: 'bad_request', status: 400 });
    expect(receiver.requests).toHaveLength(3);
  });

  it('asks a webhook that is gone only once, with a picture and a link as well', async () => {
    receiver.answers.splice(0, 1, respond(400, '{"code":10015}'));
    await expect(adapter.send(target, outgoing({ picture }), signal())).resolves.toMatchObject({ kind: 'pause', code: 'gone' });
    expect(receiver.requests).toHaveLength(1);
  });

  it('posts into the thread its address names', async () => {
    await adapter.send({ ...target, secrets: { url: `${URL_}?thread_id=77` } }, outgoing(), signal());
    expect(http.urls).toEqual([`${URL_}?thread_id=77&wait=true`]);
  });

  it.each([
    ['a webhook that was deleted', 404, '{"code":10015}', { kind: 'pause', code: 'gone', status: 404 }],
    ['the same with another status', 400, '{"code":10015}', { kind: 'pause', code: 'gone', status: 400 }],
    ['a wrong token', 401, '{"code":50027}', { kind: 'pause', code: 'unauthorized', status: 401 }],
    ['the same with another status', 403, '{"code":50027}', { kind: 'pause', code: 'unauthorized', status: 403 }],
    ['no permission', 403, '{"code":50013}', { kind: 'pause', code: 'forbidden', status: 403 }],
    ['a forum, which needs a thread', 400, '{"code":220001}', { kind: 'pause', code: 'recipient_refused', status: 400 }],
    [
      'a limit, with parts of a second',
      429,
      '{"retry_after":1.337,"global":false}',
      { kind: 'wait', code: 'rate_limited', status: 429, afterMs: 1_337 },
    ],
    // Something in between that blocks or is broken must not switch a channel off.
    ['a proxy that forbids', 403, '<html>Blocked</html>', { kind: 'retry', code: 'forbidden', status: 403 }],
    ['a proxy that knows nothing', 404, '', { kind: 'retry', code: 'not_found', status: 404 }],
    ['trouble at Discord', 502, '', { kind: 'retry', code: 'server_error', status: 502 }],
  ])('understands %s', async (_, status, body, expected) => {
    receiver.answers.splice(0, 1, respond(status, body));
    const result = await adapter.send(target, outgoing({ link: null }), signal());
    expect(result).toEqual(expected);
    expect(receiver.requests).toHaveLength(1);
    expect(JSON.stringify(result)).not.toContain('abc_DEF-9');
  });
});

describe('DiscordAdapter.configure', () => {
  const configure = (
    discord: DiscordChannelInput | undefined,
    saved: { config: Record<string, never>; secrets: DiscordSecrets | null } | null = null,
  ) => called(() => adapter.configure({ discord }, saved));
  const saved = { config: {}, secrets: { url: URL_ } };

  it('keeps the address a secret, and says only that there is one', async () => {
    await expect(configure({ url: ` ${URL_} ` })).resolves.toEqual({ config: {}, secrets: { url: URL_ }, changed: true });
    expect(adapter.view(saved)).toEqual({ discord: { hasSecret: true } });
    expect(adapter.view({ config: {}, secrets: null })).toEqual({ discord: { hasSecret: false } });
    expect(adapter.host()).toBe('discord.com');
  });

  it('keeps it while nothing new is typed, and asks for it once it cannot be read', async () => {
    await expect(configure({}, saved)).resolves.toMatchObject({ secrets: { url: URL_ }, changed: false });
    await expect(configure(undefined, saved)).resolves.toMatchObject({ changed: false });
    await expect(configure({ url: 'https://discord.com/api/webhooks/9/x' }, saved)).resolves.toMatchObject({ changed: true });
    await expect(problem(() => configure({}, { config: {}, secrets: null }))).resolves.toBe('SECRET_REQUIRED url');
  });

  it.each([
    'https://ptb.discord.com/api/webhooks/123/abc',
    'https://canary.discord.com/api/v10/webhooks/123/abc',
    'https://discordapp.com/api/webhooks/123/abc',
    'https://discord.com/api/webhooks/123/abc?thread_id=1234567890123456789',
  ])('takes %s', async (url) => {
    await expect(configure({ url })).resolves.toMatchObject({ secrets: { url } });
  });

  it('keeps nothing after the address but the thread, and shows neither', async () => {
    const url = `${URL_}/?wait=true&thread_id=77#top`;
    const configured = await configure({ url });
    expect(configured.secrets).toEqual({ url: `${URL_}?thread_id=77` });
    expect(adapter.view(configured)).toEqual({ discord: { hasSecret: true } });
    await expect(configure({ url: `${URL_}?thread_id=78` }, configured)).resolves.toMatchObject({ changed: true });
  });

  it.each([
    undefined,
    '',
    'http://discord.com/api/webhooks/123/abc',
    'https://discord.com.evil.example.com/api/webhooks/123/abc',
    'https://evil.example.com/discord.com/api/webhooks/123/abc',
    'https://discord.com@evil.example.com/api/webhooks/123/abc',
    'https://discord.com:8443/api/webhooks/123/abc',
    'https://discord.com/api/webhooks/123/abc/../../../users',
    'https://discord.com/api/webhooks/123',
    'https://discord.com/channels/1/2',
    'https://discord.com/api/webhooks/123/abc?thread_id=',
    'https://discord.com/api/webhooks/123/abc?thread_id=77%26wait=false',
    'https://discord.com/api/webhooks/123/abc?thread_id=77&thread_id=78',
  ])('refuses %s', async (url) => {
    await expect(problem(() => configure({ url }))).resolves.toBe('CHANNEL_INVALID url');
  });

  it('does not repeat the address in the reason it gives', async () => {
    const refusal = await configure({ url: 'https://discord.com/api/webhook/123/my-token' }).catch((error: Error) => error);
    expect(refusal).toBeInstanceOf(Error);
    expect(JSON.stringify(refusal) + (refusal as Error).message).not.toContain('my-token');
  });
});
