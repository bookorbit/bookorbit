vi.mock('dns/promises', () => ({ lookup: vi.fn() }));
vi.mock('undici', async (importOriginal) => ({ ...(await importOriginal<typeof import('undici')>()), fetch: vi.fn() }));

import { BadRequestException } from '@nestjs/common';
import { lookup } from 'dns/promises';
import { fetch as undiciFetch } from 'undici';

import { TooManyRedirectsException, forgetDispatchers, isRefusedDestination, safeFetchFollowingRedirects } from './safe-fetch';
import { PrivateAddressException } from './ssrf.utils';

const PUBLIC_ANSWER = [{ address: '93.184.216.34', family: 4 }] as never;
const PRIVATE_ANSWER = [{ address: '10.0.0.5', family: 4 }] as never;

function redirect(location: string | null, status = 302): Response {
  return new Response(null, { status, headers: location ? { location } : {} });
}

describe('safeFetchFollowingRedirects', () => {
  const fetchMock = vi.mocked(undiciFetch);
  const requested = () => fetchMock.mock.calls.map(([url]) => (url as string | URL).toString());

  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(lookup).mockImplementation(((host: string) => Promise.resolve(host === 'internal.example' ? PRIVATE_ANSWER : PUBLIC_ANSWER)) as never);
  });

  afterEach(() => {
    forgetDispatchers();
  });

  it('returns the first response that is not a redirect', async () => {
    fetchMock.mockResolvedValueOnce(new Response('image') as never);

    const response = await safeFetchFollowingRedirects('https://img.example/a.jpg', {}, { maxRedirects: 3 });

    expect(await response.text()).toBe('image');
    expect(requested()).toEqual(['https://img.example/a.jpg']);
  });

  it('follows a relative redirect and an absolute one, checking each destination', async () => {
    fetchMock
      .mockResolvedValueOnce(redirect('/b.jpg') as never)
      .mockResolvedValueOnce(redirect('https://cdn.example/c.jpg', 301) as never)
      .mockResolvedValueOnce(new Response('done') as never);

    const response = await safeFetchFollowingRedirects('https://img.example/a.jpg', {}, { maxRedirects: 3 });

    expect(await response.text()).toBe('done');
    expect(requested()).toEqual(['https://img.example/a.jpg', 'https://img.example/b.jpg', 'https://cdn.example/c.jpg']);
    expect(vi.mocked(lookup).mock.calls.map(([host]) => host)).toEqual(['img.example', 'img.example', 'cdn.example']);
  });

  it.each([
    ['a host that resolves privately', 'http://internal.example/secret'],
    ['a loopback address', 'http://127.0.0.1/secret'],
    ['the cloud metadata address', 'http://169.254.169.254/latest/meta-data/'],
  ])('refuses a redirect to %s before connecting to it', async (_name, location) => {
    fetchMock.mockResolvedValueOnce(redirect(location) as never);

    await expect(safeFetchFollowingRedirects('https://img.example/a.jpg', {}, { maxRedirects: 3 })).rejects.toBeInstanceOf(PrivateAddressException);

    expect(requested()).toEqual(['https://img.example/a.jpg']);
  });

  it('refuses a redirect to a scheme other than http and https', async () => {
    fetchMock.mockResolvedValueOnce(redirect('file:///etc/passwd') as never);

    await expect(safeFetchFollowingRedirects('https://img.example/a.jpg', {}, { maxRedirects: 3 })).rejects.toBeInstanceOf(BadRequestException);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('refuses a redirect whose Location cannot be parsed', async () => {
    fetchMock.mockResolvedValueOnce(redirect('http://[bad') as never);

    await expect(safeFetchFollowingRedirects('https://img.example/a.jpg', {}, { maxRedirects: 3 })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('hands back a redirect that names no destination', async () => {
    fetchMock.mockResolvedValueOnce(redirect(null, 302) as never);

    const response = await safeFetchFollowingRedirects('https://img.example/a.jpg', {}, { maxRedirects: 3 });

    expect(response.status).toBe(302);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('stops one request past the redirect limit', async () => {
    fetchMock.mockImplementation((() => Promise.resolve(redirect('https://img.example/loop.jpg'))) as never);

    await expect(safeFetchFollowingRedirects('https://img.example/a.jpg', {}, { maxRedirects: 2 })).rejects.toBeInstanceOf(TooManyRedirectsException);

    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('refuses a private start URL without making a request', async () => {
    await expect(safeFetchFollowingRedirects('http://internal.example/a.jpg', {}, { maxRedirects: 3 })).rejects.toBeInstanceOf(
      PrivateAddressException,
    );

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('connects through a pinned dispatcher on every hop, and never lets undici follow a redirect', async () => {
    fetchMock.mockResolvedValueOnce(redirect('/b.jpg') as never).mockResolvedValueOnce(new Response('done') as never);

    await safeFetchFollowingRedirects('https://img.example/a.jpg', { redirect: 'follow' }, { maxRedirects: 3 });

    for (const [, init] of fetchMock.mock.calls) {
      expect(init).toMatchObject({ redirect: 'manual', dispatcher: expect.anything() });
    }
  });

  it('passes the caller its signal and headers', async () => {
    fetchMock.mockResolvedValueOnce(new Response('ok') as never);
    const signal = new AbortController().signal;

    await safeFetchFollowingRedirects('https://img.example/a.jpg', { signal, headers: { Accept: 'image/*' } }, { maxRedirects: 3 });

    expect(fetchMock.mock.calls[0]![1]).toMatchObject({ signal, headers: { Accept: 'image/*' } });
  });
});

describe('isRefusedDestination', () => {
  it('recognises the pre-flight refusing a destination', () => {
    expect(isRefusedDestination(new PrivateAddressException())).toBe(true);
    expect(isRefusedDestination(new BadRequestException('URL must use http or https'))).toBe(true);
  });

  it('recognises the connect lookup refusing one, which fetch reports as the cause of a failure', () => {
    const failure = new TypeError('fetch failed', { cause: new PrivateAddressException() });
    expect(isRefusedDestination(failure)).toBe(true);
  });

  it('does not mistake a network fault for a refusal', () => {
    expect(isRefusedDestination(new TypeError('fetch failed', { cause: new Error('ECONNRESET') }))).toBe(false);
    expect(isRefusedDestination(new Error('timeout'))).toBe(false);
    expect(isRefusedDestination('boom')).toBe(false);
  });
});
