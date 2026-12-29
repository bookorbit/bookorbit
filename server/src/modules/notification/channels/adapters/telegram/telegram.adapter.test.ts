import type { TelegramChannelInput } from '@bookorbit/types';

import { outgoing } from '../../testing/outgoing';
import { called, problem } from '../../testing/problem';
import { respond, startReceiver, type Receiver } from '../../testing/receiver';
import { RedirectedHttp } from '../../testing/redirected-http';
import { TelegramApi } from './telegram-api';
import { TelegramAdapter, type TelegramConfig, type TelegramSecrets } from './telegram.adapter';

const TOKEN = '123456:AAE-secret_part';
const chat = { id: '42', name: 'Maya', kind: 'private' as const };
const config: TelegramConfig = { botId: '123456', bot: 'our_books_bot', chat };
const picture = { bytes: Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x80]), contentType: 'image/jpeg' as const, fileName: 'cover.jpg' };
const signal = () => AbortSignal.timeout(5_000);
const target = (own: Partial<TelegramConfig> = {}) => ({ config: { ...config, ...own }, secrets: { token: TOKEN }, allowPrivate: true });
const ok = (result: unknown = {}) => respond(200, JSON.stringify({ ok: true, result }));
const no = (status: number, parameters?: object) => respond(status, JSON.stringify({ ok: false, error_code: status, description: 'No', parameters }));

let receiver: Receiver;
let adapter: TelegramAdapter;
beforeEach(async () => {
  receiver = await startReceiver(ok());
  adapter = new TelegramAdapter(new TelegramApi(new RedirectedHttp(() => receiver.url)));
});
afterEach(() => receiver.close());

const answers = (...next: Parameters<typeof startReceiver>) => receiver.answers.splice(0, receiver.answers.length, ...next);
const methods = () => receiver.requests.map(({ path }) => path.split('/').pop());
const sent = (index = 0) => JSON.parse(receiver.requests[index].body.toString()) as { chat_id: string; text: string; entities: object[] };

describe('TelegramAdapter.send', () => {
  it('sends plain text with a bold title, and the address in full', async () => {
    await expect(adapter.send(target(), outgoing(), signal())).resolves.toEqual({ kind: 'delivered', status: 200 });

    const { message } = outgoing();
    expect(receiver.requests[0].path).toBe(`/bot${TOKEN}/sendMessage`);
    expect(sent()).toEqual({
      chat_id: '42',
      text: `${message.title}\n${message.lines.join('\n')}\nhttps://books.example.com/requests/214?tab=all`,
      entities: [{ type: 'bold', offset: 0, length: message.title.length }],
      link_preview_options: { is_disabled: true },
    });
  });

  it('needs no escaping, since nothing in it is read as formatting', async () => {
    const title = '<b>_x_ @everyone & 👩‍👩‍👧 مرحبا';
    await adapter.send(target(), outgoing({ link: null, message: { ...outgoing().message, title, lines: ['*a* <i>'] } }), signal());
    expect(sent()).toMatchObject({ text: `${title}\n*a* <i>`, entities: [{ length: title.length }] });
    expect(sent()).not.toHaveProperty('parse_mode');
  });

  it('cuts the lines and never the address', async () => {
    const message = { ...outgoing().message, title: '👩‍👩‍👧'.repeat(100), lines: ['é'.repeat(5_000)] };
    await adapter.send(target(), outgoing({ message }), signal());
    const { text } = sent();
    expect(text.length).toBeLessThanOrEqual(4_096);
    expect(text).toMatch(/^(👩‍👩‍👧)+…\né+…\nhttps:\/\/books\.example\.com\/requests\/214\?tab=all$/u);
  });

  it('brings the cover with the words below it', async () => {
    await adapter.send(target(), outgoing({ picture }), signal());
    expect(methods()).toEqual(['sendPhoto']);
    const body = receiver.requests[0].body;
    expect(body.includes(picture.bytes)).toBe(true);
    expect(body.toString()).toContain(outgoing().message.title);
    expect(body.toString()).toContain('name="caption_entities"');
  });

  it('leaves the cover out when the words do not fit below it, or when it is refused', async () => {
    const message = { ...outgoing().message, lines: ['x'.repeat(1_100)] };
    await adapter.send(target({ chat: { ...chat, id: '1' } }), outgoing({ picture, message }), signal());
    expect(methods()).toEqual(['sendMessage']);

    answers(ok(), no(400), ok());
    await expect(adapter.send(target({ chat: { ...chat, id: '2' } }), outgoing({ picture }), signal())).resolves.toMatchObject({ kind: 'delivered' });
    expect(methods()).toEqual(['sendMessage', 'sendPhoto', 'sendMessage']);
  });

  it('follows a group that grew, and remembers its new id', async () => {
    const group = { id: '-5', name: 'Family', kind: 'group' as const };
    answers(no(400, { migrate_to_chat_id: -1001234567890 }), ok());
    await expect(adapter.send(target({ chat: group }), outgoing(), signal())).resolves.toEqual({
      kind: 'delivered',
      status: 200,
      config: { ...config, chat: { ...group, id: '-1001234567890' } },
    });
    expect([sent(0).chat_id, sent(1).chat_id]).toEqual(['-5', '-1001234567890']);
  });

  it.each([
    ['a token that was revoked', [no(401)], { kind: 'pause', code: 'unauthorized', status: 401 }],
    ['a bot that is gone', [no(404)], { kind: 'pause', code: 'unauthorized', status: 404 }],
    ['a person who blocked the bot', [no(403)], { kind: 'pause', code: 'recipient_refused', status: 403 }],
    ['a chat that is gone', [no(400), no(400)], { kind: 'pause', code: 'recipient_refused', status: 400 }],
    ['a message it does not take in a chat that is there', [no(400), ok()], { kind: 'rejected', code: 'bad_request', status: 400 }],
    ['trouble before it is known whose fault it is', [no(400), no(502)], { kind: 'retry', code: 'server_error', status: 502 }],
    ['a limit before that', [no(400), no(429, { retry_after: 7 })], { kind: 'wait', code: 'rate_limited', status: 429, afterMs: 7_000 }],
    ['no answer of its own to that', [no(400), respond(200, '<html>Sign in</html>')], { kind: 'retry', code: 'server_error' }],
    ['a limit', [no(429, { retry_after: 7 })], { kind: 'wait', code: 'rate_limited', status: 429, afterMs: 7_000 }],
    ['trouble at Telegram', [no(500)], { kind: 'retry', code: 'server_error', status: 500 }],
    // Not Telegram's own words, so something in between that must not switch a channel off.
    ['a proxy that forbids', [respond(403, '<html>')], { kind: 'retry', code: 'forbidden', status: 403 }],
    ['a proxy that knows nothing', [respond(404, '')], { kind: 'retry', code: 'not_found', status: 404 }],
  ])('understands %s', async (_, replies, expected) => {
    answers(...replies);
    const result = await adapter.send(target(), outgoing(), signal());
    expect(result).toEqual(expected);
    expect(receiver.requests).toHaveLength(replies.length);
    expect(JSON.stringify(result)).not.toContain('AAE-secret_part');
  });

  it('sends a second apart in one chat, three in a group, and at once elsewhere', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const wait = vi.spyOn(adapter as unknown as { waitForTurn: (id: string, signal: AbortSignal) => Promise<void> }, 'waitForTurn');
    const stopped = AbortSignal.abort();
    try {
      await adapter.send(target(), outgoing(), signal());
      await adapter.send(target({ chat: { ...chat, id: '43' } }), outgoing(), signal());
      // Whoever has to wait hears of the end of the time that a send has.
      await expect(adapter.send(target(), outgoing(), stopped)).rejects.toThrow();
      vi.advanceTimersByTime(2_000);
      await adapter.send(target(), outgoing(), signal());
      await adapter.send(target({ chat: { ...chat, id: '-5' } }), outgoing(), signal());
      vi.advanceTimersByTime(2_900);
      await expect(adapter.send(target({ chat: { ...chat, id: '-5' } }), outgoing(), stopped)).rejects.toThrow();
      expect(wait).toHaveBeenCalledTimes(6);
      expect(receiver.requests).toHaveLength(4);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('TelegramAdapter.configure', () => {
  const configure = (telegram: TelegramChannelInput, saved: { config: TelegramConfig; secrets: TelegramSecrets | null } | null = null) =>
    adapter.configure({ telegram }, saved);
  const saved = { config, secrets: { token: TOKEN } };
  const me = ok({ id: 123456, is_bot: true, username: 'our_books_bot' });
  const family = ok({ id: -5, type: 'supergroup', title: 'Family' });

  it('asks Telegram for the names of the bot and the chat', async () => {
    answers(me, family);
    await expect(configure({ token: ` ${TOKEN} `, chatId: '-5' })).resolves.toEqual({
      config: { botId: '123456', bot: 'our_books_bot', chat: { id: '-5', name: 'Family', kind: 'group' } },
      secrets: { token: TOKEN },
      changed: true,
    });
    expect(methods()).toEqual(['getMe', 'getChat']);
    expect(adapter.view(saved)).toEqual({ telegram: { bot: 'our_books_bot', chat, hasSecret: true } });
  });

  it('asks nothing while bot and chat stay', async () => {
    await expect(configure({}, saved)).resolves.toEqual({ ...saved, changed: false });
    await expect(configure({ chatId: '42' }, saved)).resolves.toMatchObject({ changed: false });
    expect(receiver.requests).toHaveLength(0);
  });

  it('takes the chat along to a new token of the same bot, and not to another bot', async () => {
    answers(me, ok({ id: 42, type: 'private', first_name: 'Maya' }));
    await expect(configure({ token: '123456:new-token-part' }, saved)).resolves.toMatchObject({
      config: { chat },
      secrets: { token: '123456:new-token-part' },
      changed: true,
    });
    await expect(problem(() => configure({ token: '999999:other-token-part' }, saved))).resolves.toBe('CHANNEL_INVALID chatId');
  });

  it('asks for the token again once it cannot be read', async () => {
    await expect(problem(() => configure({ chatId: '43' }, { config, secrets: null }))).resolves.toBe('SECRET_REQUIRED token');
  });

  it.each([
    ['no token', {}, [], 'CHANNEL_INVALID token'],
    ['a token that would change the address', { token: '1:a/../../x', chatId: '42' }, [], 'CHANNEL_INVALID token'],
    ['a chat by its public name', { token: TOKEN, chatId: '@books' }, [], 'CHANNEL_INVALID chatId'],
    ['no chat', { token: TOKEN }, [], 'CHANNEL_INVALID chatId'],
    ['a token Telegram does not know', { token: TOKEN, chatId: '42' }, [no(401)], 'CHANNEL_INVALID token'],
    ['a chat the bot is not in', { token: TOKEN, chatId: '42' }, [me, no(400)], 'CHANNEL_INVALID chatId'],
    ['Telegram being down', { token: TOKEN, chatId: '42' }, [respond(502)], 'SERVICE_UNREACHABLE token'],
    ['Telegram going down in between', { token: TOKEN, chatId: '42' }, [me, no(500)], 'SERVICE_UNREACHABLE chatId'],
  ])('refuses %s', async (_, input, replies, expected) => {
    answers(...replies);
    await expect(problem(() => configure(input))).resolves.toBe(expected);
    expect(receiver.requests).toHaveLength(replies.length);
  });
});

describe('TelegramAdapter.sharing', () => {
  it('takes neither a bot nor a chat from a reader', async () => {
    const { sharing } = adapter;
    await expect(problem(() => sharing.configure({ telegram: { chatId: '42' } }, null))).resolves.toBe('CHANNEL_INVALID chatId');
    await expect(problem(() => sharing.configure({ telegram: { token: TOKEN } }, null))).resolves.toBe('CHANNEL_INVALID token');
    await expect(called(() => sharing.configure({ telegram: {} }, null))).resolves.toEqual({
      config: {},
      secrets: {},
      changed: true,
      unproven: true,
    });
    // The chat that was found stays when the name of the channel changes.
    await expect(called(() => sharing.configure({}, { config: { chat }, secrets: {} }))).resolves.toMatchObject({ config: { chat }, changed: false });
  });

  it('shows the reader their chat without its id, and keeps nothing of the bot with them', () => {
    const { sharing } = adapter;
    const own = { config: { chat: { ...chat, id: '77' } }, secrets: {} };
    expect(sharing.view(own)).toEqual({ telegram: { chat: { name: 'Maya', kind: 'private' } } });
    expect(sharing.view({ config: {}, secrets: {} })).toEqual({ telegram: { chat: null } });
    expect(sharing.join({ config, secrets: { token: TOKEN } }, own)).toEqual({ config: { ...config, ...own.config }, secrets: { token: TOKEN } });
    expect(sharing.learned?.({ ...config, ...own.config })).toEqual(own.config);
  });
});
