import type { AppriseChannelInput } from '@bookorbit/types';

import { ChannelHttp } from '../channel-http';
import { outgoing } from '../testing/outgoing';
import { called, problem } from '../testing/problem';
import { respond, startReceiver, type Receiver } from '../testing/receiver';
import { AppriseAdapter, type AppriseConfig, type AppriseSecrets } from './apprise.adapter';

const adapter = new AppriseAdapter(new ChannelHttp());
const signal = () => AbortSignal.timeout(5_000);

let receiver: Receiver;
beforeEach(async () => {
  receiver = await startReceiver(respond(200, '{"error":null}'));
});
afterEach(() => receiver.close());

const target = (config: Partial<AppriseConfig> = {}, secrets: AppriseSecrets = { key: 'family_1' }) => ({
  config: { server: receiver.url, tags: '', username: '', ...config },
  secrets,
  allowPrivate: true,
});

describe('AppriseAdapter.send', () => {
  it('passes the message on, to all services when no tag is set, with the link as its last line', async () => {
    await expect(adapter.send(target(), outgoing(), signal())).resolves.toEqual({ kind: 'delivered', status: 200 });

    const [request] = receiver.requests;
    expect(request).toMatchObject({ method: 'POST', path: '/notify/family_1' });
    expect(request.headers).not.toHaveProperty('authorization');
    const { message } = outgoing();
    expect(JSON.parse(request.body.toString())).toEqual({
      title: message.title,
      body: `${message.lines.join('\n')}\nhttps://books.example.com/requests/214?tab=all`,
      type: 'failure',
      format: 'text',
      tag: 'all',
    });
  });

  it('signs in and asks for the tags that are set, below a path as well', async () => {
    const config = { server: `${receiver.url}/apprise`, tags: 'family, admins', username: 'sam' };
    await adapter.send(target(config, { key: 'k', password: 'pä:ss' }), outgoing({ link: null }), signal());
    const [request] = receiver.requests;
    expect(request.path).toBe('/apprise/notify/k');
    expect(request.headers.authorization).toBe(`Basic ${Buffer.from('sam:pä:ss').toString('base64')}`);
    expect(JSON.parse(request.body.toString())).toMatchObject({ tag: 'family, admins' });
  });

  it('always has a text', async () => {
    await adapter.send(target(), outgoing({ link: null, message: { ...outgoing().message, title: 'Migration finished', lines: [] } }), signal());
    expect(JSON.parse(receiver.requests[0].body.toString())).toMatchObject({ title: 'BookOrbit', body: 'Migration finished' });
  });

  it.each([
    ['some services that failed, which is not tried again', 424, { kind: 'rejected', code: 'partly_failed', uncounted: true }],
    ['a key nothing is saved under', 404, { kind: 'retry', code: 'not_found' }],
    ['the same in the words of an older version', 204, { kind: 'retry', code: 'not_found' }],
    ['a login it needs', 401, { kind: 'retry', code: 'unauthorized' }],
    ['a tag it does not take', 400, { kind: 'rejected', code: 'bad_request' }],
    ['trouble with its own files', 500, { kind: 'retry', code: 'server_error' }],
  ])('understands %s', async (_, status, expected) => {
    receiver.answers.splice(0, 1, respond(status, ''));
    await expect(adapter.send(target(), outgoing(), signal())).resolves.toEqual({ ...expected, status });
  });

  it('gives a message up when Apprise has it and does not answer, since it may have passed it on', async () => {
    const http = { request: vi.fn().mockResolvedValue({ failure: 'timed_out', waited: true }) };
    const slow = new AppriseAdapter(http as unknown as ChannelHttp);
    await expect(slow.send(target(), outgoing(), signal())).resolves.toEqual({ kind: 'retry', code: 'timed_out', mayHaveArrived: true });
    http.request.mockResolvedValue({ failure: 'timed_out' });
    await expect(slow.send(target(), outgoing(), signal())).resolves.toEqual({ kind: 'retry', code: 'timed_out' });
  });
});

describe('AppriseAdapter.configure', () => {
  const configure = (apprise: AppriseChannelInput, saved: { config: AppriseConfig; secrets: AppriseSecrets | null } | null = null) =>
    called(() => adapter.configure({ apprise }, saved));
  const server = 'https://apprise.example.com';
  const config = { server, tags: 'family', username: 'sam' };
  const saved = (secrets: AppriseSecrets | null = { key: 'k1', password: 'pw' }) => ({ config, secrets });

  it('shows everything but the key and the password', async () => {
    await expect(configure({ server: `${server}/`, key: ' k1 ', tags: ' family ', username: 'sam', password: 'pw' })).resolves.toEqual({
      ...saved(),
      changed: true,
    });
    expect(adapter.view(saved())).toEqual({ apprise: { ...config, hasSecret: true, hasPassword: true } });
    expect(adapter.view(saved({ key: 'k1' }))).toMatchObject({ apprise: { hasSecret: true, hasPassword: false } });
    expect(adapter.view(saved(null))).toMatchObject({ apprise: { hasSecret: false, hasPassword: false } });
  });

  it('keeps what is not sent again, while the server stays', async () => {
    await expect(configure({}, saved())).resolves.toEqual({ ...saved(), changed: false });
    await expect(configure({ tags: '' }, saved())).resolves.toMatchObject({
      config: { tags: '' },
      secrets: { key: 'k1', password: 'pw' },
      changed: true,
    });
    await expect(configure({ password: null, username: '' }, saved())).resolves.toMatchObject({ secrets: { key: 'k1' }, changed: true });
  });

  it('takes neither the key nor the password to another server', async () => {
    const elsewhere = 'https://elsewhere.example.com';
    await expect(problem(() => configure({ server: elsewhere }, saved()))).resolves.toBe('SECRET_REQUIRED key');
    await expect(problem(() => configure({ server: elsewhere, key: 'k2' }, saved()))).resolves.toBe('SECRET_REQUIRED password');
    await expect(configure({ server: elsewhere, key: 'k2', password: null }, saved())).resolves.toMatchObject({ secrets: { key: 'k2' } });
    // There was none, so there is nothing to miss.
    await expect(configure({ server: elsewhere, key: 'k2' }, saved({ key: 'k1' }))).resolves.toMatchObject({ secrets: { key: 'k2' } });
  });

  it('asks for both again once they cannot be read: nobody knows any more whether there was a password', async () => {
    await expect(problem(() => configure({}, saved(null)))).resolves.toBe('SECRET_REQUIRED key');
    await expect(problem(() => configure({ key: 'k1' }, saved(null)))).resolves.toBe('SECRET_REQUIRED password');
    await expect(configure({ key: 'k1', password: null }, saved(null))).resolves.toMatchObject({ secrets: { key: 'k1' } });
  });

  it.each([
    [{ key: 'k' }, 'CHANNEL_INVALID server'],
    [{ server, key: '' }, 'CHANNEL_INVALID key'],
    [{ server, key: '../status' }, 'CHANNEL_INVALID key'],
    [{ server, key: 'k', tags: 'a;b' }, 'CHANNEL_INVALID tags'],
    [{ server, key: 'k', username: 'a:b' }, 'CHANNEL_INVALID username'],
    [{ server, key: 'k', password: 'pw' }, 'CHANNEL_INVALID username'],
    [{ server: 'http://169.254.169.254', key: 'k' }, 'ADDRESS_NOT_ALLOWED server'],
  ])('refuses %j', async (input, expected) => {
    await expect(problem(() => configure(input))).resolves.toBe(expected);
  });
});

describe('AppriseAdapter.sharing', () => {
  const { sharing } = adapter;
  const shared = { config: { server: 'http://10.0.0.5:8000', tags: 'admins', username: 'sam' }, secrets: { key: 'admin', password: 'pw' } };

  it('takes a key from a reader, and nothing else', async () => {
    await expect(called(() => sharing.configure({ apprise: { key: 'maya' } }, null))).resolves.toEqual({
      config: {},
      secrets: { key: 'maya' },
      changed: true,
    });
    for (const input of [{ server: 'http://10.0.0.6' }, { tags: 'admins' }, { username: 'x' }, { password: 'x' }, { password: null }]) {
      await expect(problem(() => sharing.configure({ apprise: { key: 'maya', ...input } }, null))).resolves.toBe(
        `CHANNEL_INVALID ${Object.keys(input)[0]}`,
      );
    }
  });

  it('calls the admin’s server with the reader’s key, for all that is saved there', () => {
    expect(sharing.join(shared, { config: {}, secrets: { key: 'maya' } })).toEqual({
      config: { ...shared.config, tags: '' },
      secrets: { key: 'maya', password: 'pw' },
    });
    expect(sharing.view({ config: {}, secrets: { key: 'maya' } })).toEqual({ apprise: { hasSecret: true } });
  });

  it('knows a key an admin uses on the same server', () => {
    const joined = (key: string, server = shared.config.server) => ({ config: { ...shared.config, server }, secrets: { key } });
    expect(sharing.takenField?.(joined('admin'), [shared])).toBe('key');
    expect(sharing.takenField?.(joined('maya'), [shared])).toBeNull();
    expect(sharing.takenField?.(joined('admin', 'http://10.0.0.6:8000'), [shared])).toBeNull();
  });

  it('is only for channels an admin shares', () => {
    expect(adapter.sharedOnly).toBe(true);
  });
});
