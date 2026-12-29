import { NotificationType, type EmailChannelInput } from '@bookorbit/types';

import { outgoing } from '../notification/channels/testing/outgoing';
import { called, problem } from '../notification/channels/testing/problem';
import { emailSendResult } from './email-channel-result';
import { EmailChannelAdapter, type EmailChannelConfig } from './email-channel.adapter';
import { EmailTransportService, type SmtpConfig } from './email-transport.service';
import { startSmtpSink, type SmtpSink } from './testing/smtp-sink';

const signal = () => AbortSignal.timeout(5_000);
const picture = { bytes: Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x80]), contentType: 'image/jpeg' as const, fileName: 'cover.jpg' };
/** Real waiting, but not for as long. */
class HastyTransport extends EmailTransportService {
  override buildTransporter(config: SmtpConfig) {
    expect(config.timeouts).toEqual({ connectMs: 10_000, greetingMs: 10_000, idleMs: 20_000 });
    return super.buildTransporter({ ...config, timeouts: { connectMs: 200, greetingMs: 200, idleMs: 200 } });
  }
}

let sink: SmtpSink;
let mailServer: Record<string, unknown>;
const servers = { findOneForServer: vi.fn(), findForServer: vi.fn() };
const encryption = { decrypt: vi.fn((value: string) => value.toUpperCase()) };
const registry = { register: vi.fn() };
const adapter = new EmailChannelAdapter(registry as never, servers as never, encryption as never, new HastyTransport());

beforeEach(async () => {
  sink = await startSmtpSink();
  mailServer = {
    host: '127.0.0.1',
    port: sink.port,
    username: 'user',
    passwordEnc: 'secret',
    fromName: 'Our library',
    fromAddress: 'library@example.com',
    auth: true,
    ssl: false,
    startTls: false,
    tlsRejectUnauthorized: true,
  };
  servers.findOneForServer.mockResolvedValue([mailServer]);
});
afterEach(() => sink.close());

const target = (addresses = ['sam@example.com']) => ({ config: { mailServerId: 3, addresses }, secrets: {}, allowPrivate: true });
const send = (overrides: Parameters<typeof outgoing>[0] = {}, addresses?: string[]) =>
  adapter.send(target(addresses), outgoing({ recipient: 'sam@example.com', ...overrides }), signal());
/** Joins folded lines and reads quoted-printable, which is how nodemailer writes text. */
const readable = (raw: string) =>
  raw.replace(/=\r\n/g, '').replace(/(=[0-9A-F]{2})+/g, (bytes) => Buffer.from(bytes.replace(/=/g, ''), 'hex').toString('utf8'));
const header = (raw: string, name: string) =>
  new RegExp(`^${name}: (.*(?:\\r\\n[ \\t].*)*)`, 'im').exec(raw.split('\r\n\r\n')[0])?.[1].replace(/\r\n/g, '');

describe('EmailChannelAdapter.send', () => {
  it('sends one mail with text, HTML and a mark that a machine wrote it', async () => {
    await expect(send()).resolves.toEqual({ kind: 'delivered', status: 250 });

    const [{ to, raw }] = sink.mails;
    const { message } = outgoing();
    expect(to).toBe('sam@example.com');
    expect(header(raw, 'From')).toBe('Our library <library@example.com>');
    expect(header(raw, 'To')).toBe('sam@example.com');
    expect(header(raw, 'Auto-Submitted')).toBe('auto-generated');
    expect(header(raw, 'Message-ID')).toBe('<11111111-1111-4111-8111-111111111111.0@example.com>');
    const text = readable(raw);
    expect(text).toContain(message.lines[0]);
    expect(text).toContain(`${message.linkLabel}: https://books.example.com/requests/214?tab=all`);
    expect(text).toContain('<a href="https://books.example.com/requests/214?tab=all"');
    expect(text).toContain('To stop these messages, change the channel there.');
  });

  it('is only for the address of its row, and for all of them when it has none', async () => {
    const addresses = ['sam@example.com', 'alex@example.com', 'kim@example.com'];
    await send({ recipient: 'alex@example.com' }, addresses);
    expect(sink.mails.map(({ to }) => to)).toEqual(['alex@example.com']);

    sink.mails.length = 0;
    await send({ recipient: null }, addresses);
    expect(sink.mails.map(({ to }) => to).sort()).toEqual([...addresses].sort());
    // Nobody sees who else gets it.
    for (const { to, raw } of sink.mails) for (const other of addresses) expect(raw.includes(other)).toBe(other === to);
  });

  it('puts the cover into the mail, which says its language', async () => {
    await send({ picture, locale: 'de', event: NotificationType.BookRequestAvailable });
    const { raw } = sink.mails[0];
    expect(raw).toContain('Content-ID: <cover@bookorbit>');
    expect(raw).toContain(picture.bytes.toString('base64'));
    expect(readable(raw)).toContain('src="cid:cover@bookorbit"');
    expect(readable(raw)).toContain('<html lang="de" dir="ltr">');
  });

  it('writes a title as text, and never as a header or as HTML', async () => {
    const title = '<b>_x_ @everyone</b>\r\nBcc: evil@example.com';
    await send({ message: { ...outgoing().message, title, lines: ['<img src=x>'] } });
    const { raw } = sink.mails[0];
    expect(header(raw, 'Subject')).toBe('<b>_x_ @everyone</b> Bcc: evil@example.com');
    expect(header(raw, 'Bcc')).toBeUndefined();
    const html = readable(raw).split('text/html')[1];
    expect(html).toContain('&lt;b&gt;_x_ @everyone&lt;/b&gt;');
    expect(html).not.toContain('<img');
  });

  it.each([
    ['a wrong login', { AUTH: '535 no' }, { kind: 'retry', code: 'unauthorized', status: 535 }],
    ['a login that does not work now', { AUTH: '454 later' }, { kind: 'retry', code: 'unauthorized', status: 454 }],
    ['an address that does not exist', { RCPT: '550 no such user' }, { kind: 'rejected', code: 'recipient_refused', status: 550 }],
    ['an address to try again later', { RCPT: '451 greylisted' }, { kind: 'later', code: 'recipient_refused', status: 451 }],
    ['a mail server that goes down', { RCPT: '421 closing' }, { kind: 'retry', code: 'server_error', status: 421 }],
    ['a sender it does not allow', { MAIL: '553 not yours' }, { kind: 'retry', code: 'forbidden', status: 553 }],
    ['a mail it does not take', { end: '554 spam' }, { kind: 'rejected', code: 'bad_request', status: 554 }],
    ['a mail that is too large', { end: '552 too big' }, { kind: 'rejected', code: 'too_large', status: 552 }],
    ['a full disk', { end: '452 full' }, { kind: 'retry', code: 'server_error', status: 452 }],
    ['no greeting', { greeting: 'hang' }, { kind: 'retry', code: 'timed_out' }],
    ['a greeting that says no', { greeting: '554 go away' }, { kind: 'retry', code: 'server_error', status: 554 }],
    ['silence before the mail was asked for', { DATA: 'hang' }, { kind: 'retry', code: 'timed_out' }],
    ['a connection that ends early', { MAIL: 'drop' }, { kind: 'retry', code: 'unreachable' }],
    // From here on the mail server has it, and may well send it.
    ['silence after the whole mail', { end: 'hang' }, { kind: 'retry', code: 'timed_out', mayHaveArrived: true }],
    ['a connection that ends after the whole mail', { end: 'drop' }, { kind: 'retry', code: 'unreachable', mayHaveArrived: true }],
  ])('understands %s', async (_, script, expected) => {
    Object.assign(sink.script, script);
    const result = await send();
    expect(result).toEqual(expected);
  });

  it('gives up a mail server that keeps answering slowly, and knows whether it has the mail', async () => {
    Object.assign(sink.script, { end: 'hang' });
    const patient = new EmailChannelAdapter(registry as never, servers as never, encryption as never, new EmailTransportService());
    const message = outgoing({ recipient: 'sam@example.com' });
    await expect(patient.send(target(), message, AbortSignal.timeout(300))).resolves.toEqual({
      kind: 'retry',
      code: 'timed_out',
      mayHaveArrived: true,
    });
    Object.assign(sink.script, { greeting: 'hang' });
    await expect(patient.send(target(), message, AbortSignal.timeout(300))).resolves.toEqual({ kind: 'retry', code: 'timed_out' });
  });

  it('tells a name that does not exist and a certificate it does not trust apart', () => {
    expect(emailSendResult({ code: 'EDNS' }, false)).toEqual({ kind: 'retry', code: 'name_not_found' });
    expect(emailSendResult({ code: 'ESOCKET', message: 'self-signed certificate' }, false)).toEqual({ kind: 'retry', code: 'tls' });
  });

  it('pauses when the mail server was deleted, or is no longer shared', async () => {
    servers.findOneForServer.mockResolvedValue([]);
    await expect(send()).resolves.toEqual({ kind: 'pause', code: 'gone' });
  });

  it('tries again when the password cannot be read: the key may be back tomorrow', async () => {
    encryption.decrypt.mockImplementationOnce(() => {
      throw new Error('bad key');
    });
    await expect(send()).resolves.toEqual({ kind: 'retry', code: 'secret_unreadable' });
    expect(sink.mails).toHaveLength(0);
  });
});

describe('EmailChannelAdapter.configure', () => {
  const configure = (email: EmailChannelInput, saved: { config: EmailChannelConfig; secrets: Record<string, never> } | null = null) =>
    adapter.configure({ email }, saved);
  const saved = { config: { mailServerId: 3, addresses: ['sam@example.com'] }, secrets: {} };

  it('takes addresses once each, as they were typed', async () => {
    await expect(configure({ mailServerId: 3, addresses: [' Sam@Example.com ', 'sam@example.com', 'alex@example.com'] })).resolves.toEqual({
      config: { mailServerId: 3, addresses: ['Sam@Example.com', 'alex@example.com'] },
      secrets: {},
      changed: true,
    });
    expect(adapter.view(saved)).toEqual({ email: saved.config });
    expect(adapter.recipients(saved.config)).toEqual(['sam@example.com']);
  });

  it('looks for the mail server only when it is another one', async () => {
    servers.findOneForServer.mockClear().mockResolvedValue([]);
    await expect(configure({}, saved)).resolves.toEqual({ ...saved, changed: false });
    await expect(configure({ addresses: ['alex@example.com'] }, saved)).resolves.toMatchObject({ changed: true });
    expect(servers.findOneForServer).not.toHaveBeenCalled();
    await expect(problem(() => configure({ mailServerId: 4 }, saved))).resolves.toBe('CHANNEL_INVALID mailServerId');
  });

  it.each([
    [{ addresses: ['sam@example.com'] }, 'mailServerId'],
    [{ mailServerId: 3 }, 'addresses'],
    [{ mailServerId: 3, addresses: [] }, 'addresses'],
    [{ mailServerId: 3, addresses: ['sam'] }, 'addresses'],
    [{ mailServerId: 3, addresses: ['sam@example.com, alex@example.com'] }, 'addresses'],
    [{ mailServerId: 3, addresses: ['sam@example.com\r\nRCPT TO:<x@example.com>'] }, 'addresses'],
    [{ mailServerId: 3, addresses: Array.from({ length: 11 }, (_, i) => `a${i}@example.com`) }, 'addresses'],
    [{ mailServerId: 3, addresses: ['sam@example.com'], address: 'alex@example.com' }, 'address'],
  ])('refuses %j', async (input, field) => {
    await expect(problem(() => configure(input))).resolves.toBe(`CHANNEL_INVALID ${field}`);
  });
});

describe('EmailChannelAdapter.sharing', () => {
  const { sharing } = adapter;

  it('takes one address from a reader, which is not proven yet', async () => {
    await expect(called(() => sharing.configure({ email: { address: 'maya@example.com' } }, null))).resolves.toEqual({
      config: { address: 'maya@example.com' },
      secrets: {},
      changed: true,
      unproven: true,
    });
    const before = { config: { address: 'maya@example.com' }, secrets: {} };
    await expect(called(() => sharing.configure({}, before))).resolves.toMatchObject({ changed: false });
    await expect(called(() => sharing.configure({ email: { address: 'tom@example.com' } }, before))).resolves.toMatchObject({
      changed: true,
      unproven: true,
    });
    // The same address in other letters: what was proven holds, and it is kept as it was typed.
    await expect(called(() => sharing.configure({ email: { address: 'Maya@Example.com' } }, before))).resolves.toMatchObject({
      config: { address: 'Maya@Example.com' },
      changed: false,
    });
    await expect(problem(() => sharing.configure({ email: { address: 'maya@example.com', mailServerId: 1 } }, null))).resolves.toBe(
      'CHANNEL_INVALID mailServerId',
    );
    await expect(problem(() => sharing.configure({ email: { addresses: ['a@example.com'] } }, null))).resolves.toBe('CHANNEL_INVALID addresses');
  });

  it('writes to the reader only, and not to those the admin entered', () => {
    const joined = sharing.join(
      { config: { mailServerId: 3, addresses: ['admin@example.com'] }, secrets: {} },
      { config: { address: 'maya@example.com' }, secrets: {} },
    );
    expect(joined.config).toEqual({ mailServerId: 3, addresses: ['maya@example.com'] });
  });

  it('mails a code, and nothing a person wrote', async () => {
    const proof = sharing.codeProof;
    expect(proof?.place({ address: 'Maya@Example.com' })).toBe('maya@example.com');
    await expect(proof?.send(target(['maya@example.com']), '012345', 'en', signal())).resolves.toEqual({ kind: 'delivered', status: 250 });
    const [{ to, raw }] = sink.mails;
    expect(to).toBe('maya@example.com');
    expect(header(raw, 'Subject')).toBe('012345 is your BookOrbit code');
    expect(readable(raw)).toContain('It works for 30 minutes.');
    expect(readable(raw)).not.toContain('sam@example.com');
  });
});

it('is there as soon as the email module is, for the channels to find', () => {
  adapter.onModuleInit();
  expect(registry.register).toHaveBeenCalledWith(adapter);
});
