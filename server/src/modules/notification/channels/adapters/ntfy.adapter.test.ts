import { NotificationType, type NtfyChannelInput } from '@bookorbit/types';

import { ChannelHttp } from '../channel-http';
import { outgoing } from '../testing/outgoing';
import { called, problem } from '../testing/problem';
import { respond, startReceiver, type Receiver } from '../testing/receiver';
import { NtfyAdapter, type NtfyConfig, type NtfySecrets } from './ntfy.adapter';

const adapter = new NtfyAdapter(new ChannelHttp());
const signal = () => AbortSignal.timeout(5_000);
const picture = { bytes: Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x80]), contentType: 'image/jpeg' as const, fileName: 'cover.jpg' };

const configure = (ntfy: NtfyChannelInput, saved: { config: NtfyConfig; secrets: NtfySecrets | null } | null = null) =>
  called(() => adapter.configure({ ntfy }, saved));
/** Read as ntfy reads it: RFC 2047, and then `\n` for a line break. */
const decoded = (header: string | string[] | undefined) => {
  const [, encoded] = /^=\?UTF-8\?B\?(.*)\?=$/.exec(String(header)) ?? [];
  return Buffer.from(encoded, 'base64').toString('utf8');
};

let receiver: Receiver;
beforeEach(async () => {
  receiver = await startReceiver(respond(200, '{"id":"abc"}'));
});
afterEach(() => receiver.close());

const target = (config: Partial<NtfyConfig> = {}, secrets: NtfySecrets = { token: 'tk_abc' }) => ({
  config: { server: receiver.url, topic: 'books', ...config },
  secrets,
  allowPrivate: true,
});

describe('NtfyAdapter.send', () => {
  it('publishes as JSON, with the link and a button, and loud when it is a problem', async () => {
    await expect(adapter.send(target(), outgoing(), signal())).resolves.toEqual({ kind: 'delivered', status: 200 });

    const [request] = receiver.requests;
    expect(request).toMatchObject({ method: 'POST', path: '/' });
    expect(request.headers.authorization).toBe('Bearer tk_abc');
    const { message } = outgoing();
    expect(JSON.parse(request.body.toString())).toEqual({
      topic: 'books',
      title: message.title,
      message: message.lines.join('\n'),
      click: 'https://books.example.com/requests/214?tab=all',
      actions: [{ action: 'view', label: message.linkLabel, url: 'https://books.example.com/requests/214?tab=all', clear: true }],
      priority: 4,
    });
  });

  it('is quiet about good news, and without a link when none can be made', async () => {
    await adapter.send(target({}, {}), outgoing({ event: NotificationType.BookRequestAvailable, link: null }), signal());

    const [request] = receiver.requests;
    expect(request.headers).not.toHaveProperty('authorization');
    const body = JSON.parse(request.body.toString()) as Record<string, unknown>;
    expect(body).not.toHaveProperty('priority');
    expect(body).not.toHaveProperty('click');
    expect(body).not.toHaveProperty('actions');
  });

  it('always has a text, or ntfy would write "triggered"', async () => {
    const message = { ...outgoing().message, title: 'Migration finished', lines: [] };
    await adapter.send(target(), outgoing({ message }), signal());
    expect(JSON.parse(receiver.requests[0].body.toString())).toMatchObject({ title: 'BookOrbit', message: 'Migration finished' });
  });

  it.each([
    ['Japanese', '図書館戦争', ['有川浩']],
    ['letters Node would send wrongly', 'Citroën, Brontë', ['Zoë']],
    ['two lines', 'Two books', ['"Dune"', '"Emma" \\ part 1']],
  ])('brings a picture and %s to the same message', async (_, title, lines) => {
    await expect(adapter.send(target(), outgoing({ picture, message: { ...outgoing().message, title, lines } }), signal())).resolves.toEqual({
      kind: 'delivered',
      status: 200,
    });

    const [request] = receiver.requests;
    expect(request).toMatchObject({ method: 'PUT', path: '/books' });
    expect(request.body).toEqual(picture.bytes);
    expect(request.headers).toMatchObject({ filename: 'cover.jpg', 'content-type': 'image/jpeg', priority: '4' });
    expect(decoded(request.headers.title)).toBe(title);
    expect(decoded(request.headers.message)).toBe(lines.join('\\n'));
    expect(decoded(request.headers.click)).toBe('https://books.example.com/requests/214?tab=all');
    expect(JSON.parse(decoded(request.headers.actions))).toEqual([expect.objectContaining({ action: 'view', clear: true })]);
  });

  it.each([
    ['a server without room for files', respond(400, '{"code":40014,"http":400,"error":"attachments not allowed"}')],
    ['a picture that is too big for it', respond(413, '{"code":41301}')],
  ])('sends the words alone to %s, and remembers', async (_, refusal) => {
    receiver.answers.splice(0, 1, refusal, respond(200));
    const result = await adapter.send(target(), outgoing({ picture }), signal());

    expect(receiver.requests.map(({ method }) => method)).toEqual(['PUT', 'POST']);
    expect(result).toEqual({ kind: 'delivered', status: 200, config: { server: receiver.url, topic: 'books', pictures: false } });
    expect(adapter.wantsPicture({ server: '', topic: '', pictures: false })).toBe(false);
    expect(adapter.wantsPicture({ server: '', topic: '' })).toBe(true);
  });

  it('does not blame the picture for another refusal', async () => {
    receiver.answers.splice(0, 1, respond(400, '{"code":40009,"error":"invalid request"}'));
    await expect(adapter.send(target(), outgoing({ picture }), signal())).resolves.toEqual({ kind: 'rejected', code: 'bad_request', status: 400 });
    expect(receiver.requests).toHaveLength(1);
  });

  it('cuts what ntfy would turn into a file', async () => {
    const message = { ...outgoing().message, title: 'ü'.repeat(2_000), lines: ['é'.repeat(5_000)] };
    await adapter.send(target(), outgoing({ message }), signal());
    const body = JSON.parse(receiver.requests[0].body.toString()) as { title: string; message: string };
    expect(Buffer.byteLength(body.title)).toBeLessThanOrEqual(1_024);
    expect(Buffer.byteLength(body.message)).toBeLessThanOrEqual(4_096);
  });

  it('publishes below a path, for a server that has one', async () => {
    await adapter.send(target({ server: `${receiver.url}/ntfy` }), outgoing(), signal());
    await adapter.send(target({ server: `${receiver.url}/ntfy` }), outgoing({ picture }), signal());
    expect(receiver.requests.map(({ path }) => path)).toEqual(['/ntfy/', '/ntfy/books']);
  });
});

describe('NtfyAdapter.configure', () => {
  const saved = (secrets: NtfySecrets | null = { token: 'tk_abc' }) => ({ config: { server: 'https://ntfy.example.com', topic: 'books' }, secrets });

  it('reads the server without a slash at its end', async () => {
    await expect(configure({ server: ' https://ntfy.example.com/ ', topic: ' books ' })).resolves.toEqual({
      config: { server: 'https://ntfy.example.com', topic: 'books' },
      secrets: {},
      changed: true,
    });
  });

  it('says whether there is a token, never which', () => {
    expect(adapter.view(saved())).toEqual({ ntfy: { server: 'https://ntfy.example.com', topic: 'books', hasSecret: true } });
    expect(adapter.view(saved({}))).toMatchObject({ ntfy: { hasSecret: false } });
    expect(adapter.view(saved(null))).toMatchObject({ ntfy: { hasSecret: false } });
    expect(adapter.host(saved().config)).toBe('ntfy.example.com');
  });

  it('keeps the token while the server stays, and also for another topic', async () => {
    await expect(configure({}, saved())).resolves.toMatchObject({ secrets: { token: 'tk_abc' }, changed: false });
    await expect(configure({ topic: 'more' }, saved())).resolves.toMatchObject({ secrets: { token: 'tk_abc' }, changed: true });
    await expect(configure({ token: null }, saved())).resolves.toMatchObject({ secrets: {}, changed: true });
  });

  it('uses a saved token only with the server it was saved for', async () => {
    const server = 'https://elsewhere.example.com';
    await expect(problem(() => configure({ server }, saved()))).resolves.toBe('SECRET_REQUIRED token');
    expect((await configure({ server, token: null }, saved())).secrets).toEqual({});
    expect((await configure({ server, token: 'tk_new' }, saved())).secrets).toEqual({ token: 'tk_new' });
    expect((await configure({ server }, saved({}))).secrets).toEqual({});
  });

  it('asks again for a token it cannot read any more', async () => {
    await expect(problem(() => configure({ topic: 'more' }, saved(null)))).resolves.toBe('SECRET_REQUIRED token');
    expect((await configure({ token: 'tk_abc' }, saved(null))).changed).toBe(true);
  });

  it('forgets that a server took no pictures once it is saved anew', async () => {
    const before = { config: { ...saved().config, pictures: false as const }, secrets: { token: 'tk_abc' } };
    expect((await configure({ topic: 'more' }, before)).config).not.toHaveProperty('pictures');
    expect(adapter.withoutLearned(before.config)).toEqual(saved().config);
  });

  it.each([
    [{ topic: 'books' }, 'CHANNEL_INVALID server'],
    [{ server: 'https://ntfy.example.com' }, 'CHANNEL_INVALID topic'],
    [{ server: 'https://ntfy.example.com', topic: '../admin' }, 'CHANNEL_INVALID topic'],
    [{ server: 'https://ntfy.example.com', topic: 'a'.repeat(65) }, 'CHANNEL_INVALID topic'],
    [{ server: 'https://ntfy.example.com?x=1', topic: 'books' }, 'CHANNEL_INVALID server'],
    [{ server: 'https://ntfy.example.com', topic: 'books', token: 'a b' }, 'CHANNEL_INVALID token'],
    [{ server: 'https://ntfy.example.com', topic: 'books', token: 'a\r\nX: 1' }, 'CHANNEL_INVALID token'],
    [{ server: 'http://169.254.169.254', topic: 'books' }, 'ADDRESS_NOT_ALLOWED server'],
  ])('refuses %j', async (input, expected) => {
    await expect(problem(() => configure(input))).resolves.toBe(expected);
  });
});

describe('NtfyAdapter.sharing', () => {
  const { sharing } = adapter;
  const shared = { config: { server: 'http://10.0.0.5:2586', topic: 'admins', pictures: false as const }, secrets: { token: 'tk_abc' } };

  it('shows readers another address of the same server, and needs one before it is open to them', async () => {
    expect(sharing.readerConfig({ server: 'https://push.example.com/' }, true)).toEqual({ server: 'https://push.example.com' });
    expect(sharing.readerConfig({}, false)).toEqual({});
    await expect(problem(() => sharing.readerConfig({}, true))).resolves.toBe('CHANNEL_INVALID readerConfig.server');
    await expect(problem(() => sharing.readerConfig({ server: 'push' }, false))).resolves.toBe('CHANNEL_INVALID readerConfig.server');
  });

  it('takes a topic from a reader, and nothing else', async () => {
    await expect(called(() => sharing.configure({ ntfy: { topic: ' maya-7f3k ' } }, null))).resolves.toEqual({
      config: { topic: 'maya-7f3k' },
      secrets: {},
      changed: true,
    });
    const saved = { config: { topic: 'maya-7f3k' }, secrets: {} };
    await expect(called(() => sharing.configure({ ntfy: {} }, saved))).resolves.toEqual({
      config: { topic: 'maya-7f3k' },
      secrets: {},
      changed: false,
    });
    expect((await sharing.configure({ ntfy: { topic: 'other' } }, saved)).changed).toBe(true);

    await expect(problem(() => sharing.configure({ ntfy: { topic: 'maya', server: 'https://evil.example.com' } }, null))).resolves.toBe(
      'CHANNEL_INVALID server',
    );
    await expect(problem(() => sharing.configure({ ntfy: { topic: 'maya', token: null } }, saved))).resolves.toBe('CHANNEL_INVALID token');
    for (const topic of ['', 'x/../../add/family', 'maya?priority=5', 'maya#1', 'a'.repeat(65)]) {
      await expect(problem(() => sharing.configure({ ntfy: { topic } }, null))).resolves.toBe('CHANNEL_INVALID topic');
    }
  });

  it('joins both halves for sending, and shows only the reader’s', () => {
    expect(sharing.join(shared, { config: { topic: 'maya' }, secrets: {} })).toEqual({
      config: { server: 'http://10.0.0.5:2586', topic: 'maya', pictures: false },
      secrets: { token: 'tk_abc' },
    });
    expect(sharing.view({ config: { topic: 'maya' }, secrets: {} })).toEqual({ ntfy: { topic: 'maya' } });
  });

  it.each([
    ['the topic of the shared channel itself', 'http://10.0.0.5:2586', 'admins', 'topic'],
    ['one another shared channel has under https', 'https://10.0.0.5', 'admins', 'topic'],
    ['the same word on another server', 'https://ntfy.sh', 'admins', null],
    ['another topic', 'http://10.0.0.5:2586', 'maya', null],
  ])('knows %s', (_, server, topic, field) => {
    const others = [{ config: { server: 'https://other.example.com', topic: 'books' }, secrets: {} }, shared];
    expect(sharing.takenField?.({ config: { server, topic }, secrets: {} }, others)).toBe(field);
  });
});
