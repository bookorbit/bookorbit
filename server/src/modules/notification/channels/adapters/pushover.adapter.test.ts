import type { PushoverChannelInput } from '@bookorbit/types';

import { outgoing } from '../testing/outgoing';
import { called, problem } from '../testing/problem';
import { respond, startReceiver, type Receiver } from '../testing/receiver';
import { RedirectedHttp } from '../testing/redirected-http';
import { PushoverAdapter, type PushoverSecrets } from './pushover.adapter';

const APP = 'a'.repeat(30);
const USER = 'u'.repeat(30);
const secrets = { applicationToken: APP, userKey: USER };
const target = { config: {}, secrets, allowPrivate: true };
const picture = { bytes: Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x80]), contentType: 'image/jpeg' as const, fileName: 'cover.jpg' };
const signal = () => AbortSignal.timeout(5_000);

let receiver: Receiver;
let adapter: PushoverAdapter;
beforeEach(async () => {
  receiver = await startReceiver(respond(200, '{"status":1}'));
  adapter = new PushoverAdapter(new RedirectedHttp(() => receiver.url));
});
afterEach(() => receiver.close());

const sent = (index = 0) => JSON.parse(receiver.requests[index].body.toString()) as Record<string, string>;

describe('PushoverAdapter.send', () => {
  it('sends the text, the link and the cover', async () => {
    await expect(adapter.send(target, outgoing({ picture }), signal())).resolves.toEqual({ kind: 'delivered', status: 200 });

    const { message } = outgoing();
    expect(receiver.requests[0].path).toBe('/1/messages.json');
    expect(sent()).toEqual({
      token: APP,
      user: USER,
      title: message.title,
      message: message.lines.join('\n'),
      url: 'https://books.example.com/requests/214?tab=all',
      url_title: message.linkLabel,
      timestamp: 1_798_372_800,
      attachment_base64: picture.bytes.toString('base64'),
      attachment_type: 'image/jpeg',
    });
  });

  it('always has a text, which Pushover insists on', async () => {
    await adapter.send(target, outgoing({ link: null, message: { ...outgoing().message, title: 'Migration finished', lines: [] } }), signal());
    expect(sent()).toMatchObject({ message: 'Migration finished' });
    expect(sent()).not.toHaveProperty('title');
    expect(sent()).not.toHaveProperty('url');
  });

  it('cuts to what fits, between characters, and leaves out an address that does not', async () => {
    const message = { ...outgoing().message, title: 'é'.repeat(400), lines: ['👩‍👩‍👧'.repeat(500)] };
    await adapter.send(target, outgoing({ message, link: `https://books.example.com/${'x'.repeat(500)}` }), signal());
    expect(sent().title).toBe(`${'é'.repeat(249)}…`);
    expect(sent().message.length).toBeLessThanOrEqual(1_024);
    expect(sent().message).toMatch(/^(👩‍👩‍👧)+…$/u);
    expect(sent()).not.toHaveProperty('url');
  });

  it.each([
    ['too big', 413, '{"status":0}'],
    ['not taken', 400, '{"attachment_base64":"is not valid","status":0}'],
  ])('sends the words without a picture that is %s', async (_, status, body) => {
    receiver.answers.splice(0, 1, respond(status, body), respond(200, '{"status":1}'));
    await expect(adapter.send(target, outgoing({ picture }), signal())).resolves.toMatchObject({ kind: 'delivered' });
    expect(sent()).toHaveProperty('attachment_base64');
    expect(sent(1)).not.toHaveProperty('attachment_base64');
  });

  it('does not ask again with a key it was told is wrong', async () => {
    receiver.answers.splice(0, 1, respond(400, '{"user":"invalid","status":0}'));
    await expect(adapter.send(target, outgoing({ picture }), signal())).resolves.toMatchObject({ kind: 'pause' });
    expect(receiver.requests).toHaveLength(1);
  });

  it.each([
    ['a wrong user key', 400, '{"user":"invalid","errors":["user identifier is invalid"],"status":0}', { kind: 'pause', code: 'recipient_refused' }],
    [
      'a wrong application token',
      400,
      '{"token":"invalid","errors":["application token is invalid"],"status":0}',
      { kind: 'pause', code: 'unauthorized' },
    ],
    ['the limit of the month', 429, '{"status":0,"errors":["application has reached its monthly limit"]}', { kind: 'pause', code: 'quota_reached' }],
    ['a message it does not take', 400, '{"status":0,"errors":["message cannot be blank"]}', { kind: 'rejected', code: 'bad_request' }],
    ['a proxy that asks to slow down', 429, 'slow down', { kind: 'wait', code: 'rate_limited' }],
    ['trouble at Pushover', 500, '', { kind: 'retry', code: 'server_error' }],
  ])('understands %s', async (_, status, body, expected) => {
    receiver.answers.splice(0, 1, respond(status, body));
    const result = await adapter.send(target, outgoing(), signal());
    expect(result).toMatchObject({ ...expected, status });
    expect(JSON.stringify(result)).not.toContain(APP);
  });

  it('is asked for by two at once at most', () => {
    expect(adapter.places).toBe(2);
  });
});

describe('PushoverAdapter.configure', () => {
  const configure = (pushover: PushoverChannelInput, saved: { config: Record<string, never>; secrets: PushoverSecrets | null } | null = null) =>
    called(() => adapter.configure({ pushover }, saved));
  const saved = { config: {}, secrets };

  it('keeps both keys to itself', async () => {
    await expect(configure({ applicationToken: ` ${APP} `, userKey: USER })).resolves.toEqual({ config: {}, secrets, changed: true });
    expect(adapter.view(saved)).toEqual({ pushover: { hasSecret: true } });
    expect(adapter.view({ config: {}, secrets: null })).toEqual({ pushover: { hasSecret: false } });
  });

  it('changes one and keeps the other', async () => {
    await expect(configure({}, saved)).resolves.toMatchObject({ secrets, changed: false });
    await expect(configure({ userKey: 'g'.repeat(30) }, saved)).resolves.toMatchObject({
      secrets: { applicationToken: APP, userKey: 'g'.repeat(30) },
      changed: true,
    });
  });

  it('asks for both again, by name, once they cannot be read', async () => {
    const lost = { config: {}, secrets: null };
    await expect(problem(() => configure({}, lost))).resolves.toBe('SECRET_REQUIRED applicationToken');
    await expect(problem(() => configure({ applicationToken: APP }, lost))).resolves.toBe('SECRET_REQUIRED userKey');
    await expect(configure({ applicationToken: APP, userKey: USER }, lost)).resolves.toMatchObject({ changed: true });
  });

  it.each([
    [{ userKey: USER }, 'applicationToken'],
    [{ applicationToken: APP }, 'userKey'],
    [{ applicationToken: APP.slice(1), userKey: USER }, 'applicationToken'],
    [{ applicationToken: APP, userKey: `${USER.slice(1)}!` }, 'userKey'],
  ])('refuses %j', async (input, field) => {
    await expect(problem(() => configure(input))).resolves.toBe(`CHANNEL_INVALID ${field}`);
  });
});

describe('PushoverAdapter.sharing', () => {
  it('takes a user key from a reader, and never an application token', async () => {
    const { sharing } = adapter;
    await expect(called(() => sharing.configure({ pushover: { userKey: USER } }, null))).resolves.toEqual({
      config: {},
      secrets: { userKey: USER },
      changed: true,
    });
    await expect(called(() => sharing.configure({ pushover: {} }, { config: {}, secrets: { userKey: USER } }))).resolves.toMatchObject({
      changed: false,
    });
    await expect(problem(() => sharing.configure({ pushover: { userKey: USER, applicationToken: APP } }, null))).resolves.toBe(
      'CHANNEL_INVALID applicationToken',
    );
    await expect(problem(() => sharing.configure({ pushover: {} }, { config: {}, secrets: null }))).resolves.toBe('SECRET_REQUIRED userKey');
  });

  it('sends to the reader with the admin’s token, and shows neither', () => {
    const { sharing } = adapter;
    const own = { config: {}, secrets: { userKey: 'r'.repeat(30) } };
    expect(sharing.join({ config: {}, secrets }, own).secrets).toEqual({ applicationToken: APP, userKey: 'r'.repeat(30) });
    expect(sharing.view(own)).toEqual({ pushover: { hasSecret: true } });
  });
});
