import { lookup } from 'dns/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('dns/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('dns/promises')>();
  return { ...actual, lookup: vi.fn(actual.lookup) };
});

import { PrivateAddressException, RemoteHostResolutionException } from '../../../common/utils/ssrf.utils';
import { ChannelHttp, answerResult, failureCode, retryAfterMs } from './channel-http';
import { respond, startReceiver, type Receiver } from './testing/receiver';

const http = new ChannelHttp();
let receiver: Receiver | undefined;

afterEach(async () => {
  await receiver?.close();
  receiver = undefined;
});

describe('ChannelHttp', () => {
  it('sends what it was given, and says who it is', async () => {
    receiver = await startReceiver(respond(200, '{"ok":true}'));
    const answer = await http.request(`${receiver.url}/hook`, { headers: { 'X-Key': 'a' }, body: 'Grüße', allowPrivate: true });

    expect(answer).toEqual({ status: 200, text: '{"ok":true}', retryAfterMs: null });
    expect(receiver.requests).toHaveLength(1);
    expect(receiver.requests[0]).toMatchObject({ method: 'POST', path: '/hook' });
    expect(receiver.requests[0].headers).toMatchObject({ 'x-key': 'a', 'user-agent': 'BookOrbit' });
    expect(receiver.requests[0].body.toString()).toBe('Grüße');
  });

  it('sends bytes as they are', async () => {
    receiver = await startReceiver();
    const bytes = Buffer.from([0xff, 0xd8, 0x00, 0x80, 0xfe]);
    await http.request(receiver.url, { method: 'PUT', body: bytes, allowPrivate: true });

    expect(receiver.requests[0].body).toEqual(bytes);
  });

  it('does not follow a redirect', async () => {
    const elsewhere = await startReceiver();
    receiver = await startReceiver(respond(302, '', { Location: elsewhere.url }));
    const answer = await http.request(receiver.url, { headers: { Authorization: 'Bearer secret' }, body: '{}', allowPrivate: true });
    await elsewhere.close();

    expect(elsewhere.requests).toHaveLength(0);
    expect(answerResult(answer)).toEqual({ kind: 'retry', code: 'redirected', status: 302 });
  });

  it('counts a message as delivered when a 200 comes with more than anybody needs', async () => {
    receiver = await startReceiver(respond(200, 'x'.repeat(200_000)));
    const answer = await http.request(receiver.url, { body: '{}', allowPrivate: true });

    expect(answer).toEqual({ status: 200, text: '', retryAfterMs: null });
    expect(answerResult(answer)).toEqual({ kind: 'delivered', status: 200 });
  });

  it('keeps the status of a refusal with a long page behind it', async () => {
    receiver = await startReceiver(respond(502, 'x'.repeat(200_000)));
    expect(answerResult(await http.request(receiver.url, { body: '{}', allowPrivate: true }))).toEqual({
      kind: 'retry',
      code: 'server_error',
      status: 502,
    });
  });

  it('gives up on a service that does not answer', async () => {
    receiver = await startReceiver(() => undefined);
    await expect(http.request(receiver.url, { body: '{}', allowPrivate: true, timeoutMs: 50 })).resolves.toEqual({
      failure: 'timed_out',
      waited: true,
    });
  });

  it('stops when the whole send has run out of time', async () => {
    receiver = await startReceiver(() => undefined);
    const signal = AbortSignal.timeout(50);
    await expect(http.request(receiver.url, { body: '{}', allowPrivate: true, signal })).resolves.toEqual({ failure: 'timed_out' });
  });

  it('says so when nobody listens', async () => {
    receiver = await startReceiver();
    const { url } = receiver;
    await receiver.close();
    await expect(http.request(url, { body: '{}', allowPrivate: true })).resolves.toEqual({ failure: 'unreachable' });
  });

  it('connects to the address that was checked, and does not ask for the name again', async () => {
    receiver = await startReceiver();
    // Only the lookup that checks knows this name. A connection that asked by itself would not find it.
    vi.mocked(lookup).mockResolvedValue([{ address: '127.0.0.1', family: 4 }] as never);
    try {
      const url = `http://service.invalid:${new URL(receiver.url).port}/hook`;
      await expect(http.request(url, { body: '{}', allowPrivate: true })).resolves.toMatchObject({ status: 200 });
      expect(receiver.requests[0].headers.host).toMatch(/^service\.invalid/);
    } finally {
      vi.mocked(lookup).mockReset();
    }
  });

  it('refuses this machine and the home network unless told otherwise', async () => {
    receiver = await startReceiver();
    await expect(http.request(receiver.url, { body: '{}', allowPrivate: false })).resolves.toEqual({ failure: 'private_address' });
    await expect(http.request('http://192.168.1.10/', { body: '{}', allowPrivate: false })).resolves.toEqual({ failure: 'private_address' });
    expect(receiver.requests).toHaveLength(0);
  });

  it.each(['http://169.254.169.254/latest/meta-data', 'http://[fe80::1]/', 'http://[fd00:ec2::254]/', 'http://[::ffff:169.254.169.254]/'])(
    'refuses %s for everybody',
    async (url) => {
      await expect(http.request(url, { body: '{}', allowPrivate: true })).resolves.toEqual({ failure: 'private_address' });
    },
  );
});

describe('answerResult', () => {
  it.each([
    [200, { kind: 'delivered', status: 200 }],
    [204, { kind: 'delivered', status: 204 }],
    [301, { kind: 'retry', code: 'redirected', status: 301 }],
    [400, { kind: 'rejected', code: 'bad_request', status: 400 }],
    [401, { kind: 'retry', code: 'unauthorized', status: 401 }],
    [403, { kind: 'retry', code: 'forbidden', status: 403 }],
    [404, { kind: 'retry', code: 'not_found', status: 404 }],
    [405, { kind: 'retry', code: 'not_found', status: 405 }],
    [408, { kind: 'retry', code: 'timed_out', status: 408 }],
    [410, { kind: 'pause', code: 'gone', status: 410 }],
    [413, { kind: 'rejected', code: 'too_large', status: 413 }],
    [422, { kind: 'rejected', code: 'bad_request', status: 422 }],
    [500, { kind: 'retry', code: 'server_error', status: 500 }],
    [503, { kind: 'retry', code: 'server_error', status: 503 }],
  ])('reads %i', (status, expected) => {
    expect(answerResult({ status, text: '', retryAfterMs: null })).toEqual(expected);
  });

  it('waits as long as it is asked to, or a minute', () => {
    expect(answerResult({ status: 429, text: '', retryAfterMs: 5_000 })).toEqual({ kind: 'wait', code: 'rate_limited', status: 429, afterMs: 5_000 });
    expect(answerResult({ status: 429, text: '', retryAfterMs: null })).toMatchObject({ kind: 'wait', afterMs: 60_000 });
  });

  it('tries again when there was no answer at all, a name that is not found included', () => {
    expect(answerResult({ failure: 'name_not_found' })).toEqual({ kind: 'retry', code: 'name_not_found' });
  });
});

describe('failureCode', () => {
  const wrapped = (cause: unknown) => new TypeError('fetch failed', { cause });
  const withCode = (code: string) => Object.assign(new Error('low level'), { code });

  it.each([
    [new PrivateAddressException(), 'private_address'],
    [wrapped(new PrivateAddressException()), 'private_address'],
    [new RemoteHostResolutionException(), 'name_not_found'],
    [wrapped(withCode('ENOTFOUND')), 'name_not_found'],
    [wrapped(withCode('EAI_AGAIN')), 'name_not_found'],
    [new DOMException('late', 'TimeoutError'), 'timed_out'],
    [wrapped(withCode('UND_ERR_CONNECT_TIMEOUT')), 'timed_out'],
    [wrapped(new AggregateError([withCode('ETIMEDOUT'), withCode('ENETUNREACH')])), 'timed_out'],
    [wrapped(withCode('SELF_SIGNED_CERT_IN_CHAIN')), 'tls'],
    [wrapped(withCode('CERT_HAS_EXPIRED')), 'tls'],
    [wrapped(withCode('ERR_TLS_CERT_ALTNAME_INVALID')), 'tls'],
    [wrapped(withCode('ECONNREFUSED')), 'unreachable'],
    ['something else', 'unreachable'],
  ])('reads %s as %s', (error, code) => {
    expect(failureCode(error)).toBe(code);
  });
});

describe('retryAfterMs', () => {
  const now = Date.parse('2026-12-27T12:00:00Z');

  it.each([
    [null, null],
    ['30', 30_000],
    ['0.5', 500],
    ['Sun, 27 Dec 2026 12:01:30 GMT', 90_000],
    ['Sun, 27 Dec 2026 11:00:00 GMT', 0],
    ['soon', null],
  ])('reads %s', (header, expected) => {
    expect(retryAfterMs(header, now)).toBe(expected);
  });
});
