import { BadRequestException } from '@nestjs/common';

vi.mock('dns/promises', () => ({
  lookup: vi.fn(),
}));

import { lookup } from 'dns/promises';
import {
  ensureSafeUrl,
  ensureSafeRemoteHost,
  isLinkLocalOrMetadataAddress,
  isPrivateOrLocalAddress,
  LinkLocalAddressException,
  PrivateAddressException,
  RemoteHostResolutionException,
} from './ssrf.utils';

const lookupMock = vi.mocked(lookup);

describe('ensureSafeRemoteHost', () => {
  beforeEach(() => vi.resetAllMocks());

  it('passes for a public IPv4 address', async () => {
    lookupMock.mockResolvedValue([{ address: '93.184.216.34', family: 4 }] as never);
    await expect(ensureSafeRemoteHost('example.com')).resolves.toBeUndefined();
  });

  it('throws PrivateAddressException for localhost', async () => {
    lookupMock.mockResolvedValue([{ address: '127.0.0.1', family: 4 }] as never);
    const err = await ensureSafeRemoteHost('localhost').catch((e) => e);
    expect(err).toBeInstanceOf(PrivateAddressException);
    expect(err).toBeInstanceOf(BadRequestException);
  });

  it('throws PrivateAddressException for .local hostname', async () => {
    lookupMock.mockResolvedValue([{ address: '192.168.1.1', family: 4 }] as never);
    await expect(ensureSafeRemoteHost('keycloak.local')).rejects.toBeInstanceOf(PrivateAddressException);
  });

  it('throws PrivateAddressException for .localhost hostname', async () => {
    await expect(ensureSafeRemoteHost('app.localhost')).rejects.toBeInstanceOf(PrivateAddressException);
  });

  it('allows localhost when allowLocal is enabled', async () => {
    await expect(ensureSafeRemoteHost('localhost', { allowLocal: true })).resolves.toBeUndefined();
    expect(lookupMock).not.toHaveBeenCalled();
  });

  it('throws PrivateAddressException for private IPv4 literal (10.x.x.x)', async () => {
    await expect(ensureSafeRemoteHost('10.0.0.1')).rejects.toBeInstanceOf(PrivateAddressException);
    expect(lookupMock).not.toHaveBeenCalled();
  });

  it('throws PrivateAddressException for private IPv4 literal (172.16.x.x)', async () => {
    await expect(ensureSafeRemoteHost('172.16.0.1')).rejects.toBeInstanceOf(PrivateAddressException);
  });

  it('throws PrivateAddressException for private IPv4 literal (192.168.x.x)', async () => {
    await expect(ensureSafeRemoteHost('192.168.1.1')).rejects.toBeInstanceOf(PrivateAddressException);
  });

  it('throws PrivateAddressException for private IPv4 via DNS (10.x.x.x)', async () => {
    lookupMock.mockResolvedValue([{ address: '10.0.0.1', family: 4 }] as never);
    await expect(ensureSafeRemoteHost('internal')).rejects.toBeInstanceOf(PrivateAddressException);
  });

  it('throws PrivateAddressException for private IPv4 via DNS (172.16.x.x)', async () => {
    lookupMock.mockResolvedValue([{ address: '172.16.0.1', family: 4 }] as never);
    await expect(ensureSafeRemoteHost('internal')).rejects.toBeInstanceOf(PrivateAddressException);
  });

  it('throws PrivateAddressException for private IPv4 via DNS (192.168.x.x)', async () => {
    lookupMock.mockResolvedValue([{ address: '192.168.1.1', family: 4 }] as never);
    await expect(ensureSafeRemoteHost('internal')).rejects.toBeInstanceOf(PrivateAddressException);
  });

  it('throws PrivateAddressException for 169.254.x.x (link-local)', async () => {
    lookupMock.mockResolvedValue([{ address: '169.254.0.1', family: 4 }] as never);
    await expect(ensureSafeRemoteHost('metadata')).rejects.toBeInstanceOf(PrivateAddressException);
  });

  it('throws BadRequestException when DNS lookup fails', async () => {
    lookupMock.mockRejectedValue(new Error('ENOTFOUND'));
    const error = await ensureSafeRemoteHost('unresolvable.invalid').catch((caught) => caught);
    expect(error).toBeInstanceOf(RemoteHostResolutionException);
    expect(error).toBeInstanceOf(BadRequestException);
  });

  it('throws PrivateAddressException when any resolved address is private (even if some are public)', async () => {
    lookupMock.mockResolvedValue([
      { address: '93.184.216.34', family: 4 },
      { address: '10.0.0.1', family: 4 },
    ] as never);
    await expect(ensureSafeRemoteHost('mixed')).rejects.toBeInstanceOf(PrivateAddressException);
  });

  it('throws PrivateAddressException for IPv6 loopback literal', async () => {
    await expect(ensureSafeRemoteHost('[::1]')).rejects.toBeInstanceOf(PrivateAddressException);
  });

  it('throws PrivateAddressException for IPv6 loopback via DNS', async () => {
    lookupMock.mockResolvedValue([{ address: '::1', family: 6 }] as never);
    await expect(ensureSafeRemoteHost('ip6-localhost')).rejects.toBeInstanceOf(PrivateAddressException);
  });

  it('allows private IPv4 literals when allowPrivate is enabled', async () => {
    await expect(ensureSafeRemoteHost('192.168.1.10', { allowPrivate: true })).resolves.toBeUndefined();
    expect(lookupMock).not.toHaveBeenCalled();
  });

  it('allows private DNS resolutions when allowPrivate is enabled', async () => {
    lookupMock.mockResolvedValue([{ address: '10.0.0.7', family: 4 }] as never);
    await expect(ensureSafeRemoteHost('internal', { allowPrivate: true })).resolves.toBeUndefined();
  });

  it('allows mixed public/private DNS resolutions when allowPrivate is enabled', async () => {
    lookupMock.mockResolvedValue([
      { address: '93.184.216.34', family: 4 },
      { address: '10.0.0.1', family: 4 },
    ] as never);
    await expect(ensureSafeRemoteHost('mixed', { allowPrivate: true })).resolves.toBeUndefined();
  });

  it('PrivateAddressException message describes the private-address case', async () => {
    const err = await ensureSafeRemoteHost('192.168.1.1').catch((e) => e);
    expect(err).toBeInstanceOf(PrivateAddressException);
    expect(err.getResponse()).toMatchObject({ message: 'URL resolves to a private or local address' });
  });
});

describe('ensureSafeUrl', () => {
  beforeEach(() => vi.resetAllMocks());

  it('returns a parsed URL for a safe https URL', async () => {
    lookupMock.mockResolvedValue([{ address: '93.184.216.34', family: 4 }] as never);
    const result = await ensureSafeUrl('https://example.com/path');
    expect(result).toBeInstanceOf(URL);
    expect(result.hostname).toBe('example.com');
  });

  it('throws BadRequestException for an invalid URL', async () => {
    await expect(ensureSafeUrl('not-a-url')).rejects.toBeInstanceOf(BadRequestException);
  });

  it('throws BadRequestException for non-http(s) protocol', async () => {
    await expect(ensureSafeUrl('ftp://example.com')).rejects.toBeInstanceOf(BadRequestException);
  });

  it('throws PrivateAddressException when host resolves to private IP', async () => {
    lookupMock.mockResolvedValue([{ address: '192.168.1.1', family: 4 }] as never);
    await expect(ensureSafeUrl('https://internal.lan')).rejects.toBeInstanceOf(PrivateAddressException);
  });

  it('PrivateAddressException from ensureSafeUrl is also a BadRequestException', async () => {
    lookupMock.mockResolvedValue([{ address: '192.168.1.1', family: 4 }] as never);
    await expect(ensureSafeUrl('https://internal.lan')).rejects.toBeInstanceOf(BadRequestException);
  });

  it('allows private targets when allowPrivate is enabled', async () => {
    lookupMock.mockResolvedValue([{ address: '192.168.1.1', family: 4 }] as never);
    await expect(ensureSafeUrl('https://internal.lan', { allowPrivate: true })).resolves.toBeInstanceOf(URL);
  });
});

/**
 * IPv6 forms that deliver to an IPv4 address: through a NAT64 gateway, a 6to4 relay or a host
 * that still honours the deprecated compatible form. Each is judged by the IPv4 it carries.
 */
describe('IPv6 addresses that carry an IPv4 address', () => {
  beforeEach(() => vi.resetAllMocks());

  const PRIVATE_V4 = ['10.0.0.1', '172.16.0.1', '172.31.255.254', '192.168.1.1', '127.0.0.1', '169.254.169.254', '100.64.0.1', '0.0.0.1'];
  const PUBLIC_V4 = ['8.8.8.8', '93.184.216.34'];

  function hexGroups(v4: string): [string, string] {
    const [a, b, c, d] = v4.split('.').map(Number);
    return [((a << 8) | b).toString(16), ((c << 8) | d).toString(16)];
  }

  const FORMS: Array<[string, (v4: string) => string]> = [
    ['NAT64', (v4) => `64:ff9b::${hexGroups(v4).join(':')}`],
    ['NAT64 dotted', (v4) => `64:ff9b::${v4}`],
    ['6to4', (v4) => `2002:${hexGroups(v4).join(':')}::1`],
    ['IPv4-compatible', (v4) => `::${hexGroups(v4).join(':')}`],
    ['IPv4-compatible dotted', (v4) => `::${v4}`],
    ['IPv4-mapped', (v4) => `::ffff:${hexGroups(v4).join(':')}`],
    ['IPv4-translated', (v4) => `::ffff:0:${hexGroups(v4).join(':')}`],
  ];

  const privateCases = FORMS.flatMap(([form, write]) => PRIVATE_V4.map((v4) => [form, v4, write(v4)] as const));
  const publicCases = FORMS.flatMap(([form, write]) => PUBLIC_V4.map((v4) => [form, v4, write(v4)] as const));

  it.each(privateCases)('%s around %s (%s) is private', (_form, _v4, address) => {
    expect(isPrivateOrLocalAddress(address)).toBe(true);
  });

  it.each(privateCases)('%s around %s refuses the literal [%s]', async (_form, _v4, address) => {
    await expect(ensureSafeUrl(`http://[${address}]/`)).rejects.toBeInstanceOf(PrivateAddressException);
    expect(lookupMock).not.toHaveBeenCalled();
  });

  it.each(privateCases)('%s around %s refuses a name answering %s', async (_form, _v4, address) => {
    lookupMock.mockResolvedValue([{ address, family: 6 }] as never);
    await expect(ensureSafeUrl('https://feeds.example.com/x')).rejects.toBeInstanceOf(PrivateAddressException);
  });

  it.each(publicCases)('%s around public %s (%s) stays allowed', async (_form, _v4, address) => {
    expect(isPrivateOrLocalAddress(address)).toBe(false);
    await expect(ensureSafeUrl(`http://[${address}]/`)).resolves.toBeInstanceOf(URL);
    lookupMock.mockResolvedValue([{ address, family: 6 }] as never);
    await expect(ensureSafeUrl('https://feeds.example.com/x')).resolves.toBeInstanceOf(URL);
  });

  /** The local-use NAT64 prefix places the IPv4 by a prefix length only the network knows. */
  it('refuses the local-use NAT64 prefix whatever follows it', async () => {
    for (const address of ['64:ff9b:1::a00:1', '64:ff9b:1::808:808', '64:ff9b:1:a00:1::']) {
      expect(isPrivateOrLocalAddress(address)).toBe(true);
      await expect(ensureSafeUrl(`http://[${address}]/`)).rejects.toBeInstanceOf(PrivateAddressException);
    }
  });

  /** Teredo hides the IPv4 address it reaches, and nothing legitimate is served from it. */
  it('refuses the Teredo prefix whatever follows it', async () => {
    for (const address of ['2001:0:4136:e378:8000:63bf:3f57:fefe', '2001::1', '2001:0:c000:201::3f57:fefe']) {
      expect(isPrivateOrLocalAddress(address)).toBe(true);
      expect(isLinkLocalOrMetadataAddress(address)).toBe(true);
      await expect(ensureSafeUrl(`http://[${address}]/`)).rejects.toBeInstanceOf(PrivateAddressException);
    }
  });

  it('leaves ordinary public IPv6 addresses alone', () => {
    for (const address of ['2606:4700::1111', '2001:4860:4860::8888', '2a00:1450:4001:80e::200e', '64:ff9c::a00:1', '2003:a00:1::1']) {
      expect(isPrivateOrLocalAddress(address)).toBe(false);
    }
  });

  /** The metadata guard holds where private addresses are allowed, so it reads the same forms. */
  it.each([
    ['64:ff9b::a9fe:a9fe'],
    ['64:ff9b::169.254.169.254'],
    ['2002:a9fe:a9fe::1'],
    ['::169.254.169.254'],
    ['::ffff:0:a9fe:a9fe'],
    ['64:ff9b:1::a00:1'],
  ])('refuses %s as link-local where private addresses are allowed', async (address) => {
    expect(isLinkLocalOrMetadataAddress(address)).toBe(true);
    await expect(ensureSafeUrl(`http://[${address}]/`, { allowPrivate: true, blockLinkLocal: true })).rejects.toBeInstanceOf(
      LinkLocalAddressException,
    );
  });

  it('lets a carried private address through where private addresses are allowed', async () => {
    expect(isLinkLocalOrMetadataAddress('64:ff9b::a00:1')).toBe(false);
    await expect(ensureSafeUrl('http://[64:ff9b::a00:1]/', { allowPrivate: true, blockLinkLocal: true })).resolves.toBeInstanceOf(URL);
  });
});
