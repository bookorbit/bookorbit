import { lookup } from 'dns/promises';
import { BadRequestException } from '@nestjs/common';
import { isIP } from 'net';

const SAFE_PROTOCOLS = new Set(['http:', 'https:']);
const CLEARTEXT_PROTOCOLS = new Set(['http:']);

export class PrivateAddressException extends BadRequestException {
  constructor(message = 'URL resolves to a private or local address') {
    super(message);
  }
}

/** Link-local and cloud metadata addresses, refused even where private ones are allowed. */
export class LinkLocalAddressException extends PrivateAddressException {
  constructor() {
    super('URL resolves to a link-local or cloud metadata address');
  }
}

export class RemoteHostResolutionException extends BadRequestException {
  constructor() {
    super('Unable to resolve URL host');
  }
}

export interface SafeRemoteHostOptions {
  allowLocal?: boolean;
  allowPrivate?: boolean;
  /**
   * Refuse link-local and cloud metadata addresses whatever else is allowed. For a caller that
   * allows private addresses but holds a server secret, which must never be one URL away from the
   * metadata service.
   */
  blockLinkLocal?: boolean;
  blockCleartextProtocols?: boolean;
}

export async function ensureSafeUrl(rawUrl: string, options?: SafeRemoteHostOptions): Promise<URL> {
  const candidate = rawUrl.trim();
  if (!candidate) throw new BadRequestException('Invalid URL');

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new BadRequestException('Invalid URL');
  }

  if (CLEARTEXT_PROTOCOLS.has(parsed.protocol) && options?.blockCleartextProtocols) {
    throw new BadRequestException('URL may not use cleartext protocols');
  }

  if (!SAFE_PROTOCOLS.has(parsed.protocol)) {
    throw new BadRequestException('URL must use http or https');
  }

  await ensureSafeRemoteHost(parsed.hostname, options);
  return parsed;
}

export async function ensureSafeRemoteHost(hostname: string, options?: SafeRemoteHostOptions): Promise<void> {
  const normalizedHost = hostname.trim().toLowerCase();
  if (!normalizedHost) throw new BadRequestException('URL host is required');

  if (normalizedHost === 'localhost' || normalizedHost.endsWith('.localhost') || normalizedHost.endsWith('.local')) {
    if (!options?.allowLocal && !options?.allowPrivate) {
      throw new PrivateAddressException();
    }
    return; // explicitly local host, allowed when local/private override is enabled
  }

  // URL.hostname wraps IPv6 in brackets (e.g. [::1]); strip them for isIP/range checks
  const bareHost = normalizedHost.startsWith('[') && normalizedHost.endsWith(']') ? normalizedHost.slice(1, -1) : normalizedHost;

  const ipFamily = isIP(bareHost);
  if (ipFamily > 0) {
    if (options?.blockLinkLocal && isLinkLocalOrMetadataAddress(bareHost)) {
      throw new LinkLocalAddressException();
    }
    if (isPrivateOrLocalAddress(bareHost) && !options?.allowPrivate) {
      throw new PrivateAddressException();
    }
    return;
  }

  let resolved: any[];
  try {
    resolved = await lookup(normalizedHost, { all: true, verbatim: true });
  } catch {
    throw new RemoteHostResolutionException();
  }

  if (resolved.length === 0) throw new RemoteHostResolutionException();
  if (options?.blockLinkLocal && resolved.some((entry) => isLinkLocalOrMetadataAddress(entry.address))) {
    throw new LinkLocalAddressException();
  }
  if (resolved.some((entry) => isPrivateOrLocalAddress(entry.address)) && !options?.allowPrivate) {
    throw new PrivateAddressException();
  }
}

/** Exported so the one lookup a connection actually uses can apply the same policy. */
export function isPrivateOrLocalAddress(address: string): boolean {
  const normalized = normalizeAddress(address);
  const family = isIP(normalized);
  if (family === 4) return isPrivateOrLocalV4(normalized);
  if (family !== 6) return true;

  const groups = expandIpv6(normalized);
  if (!groups) return true;
  const carried = carriedIpv4(groups);
  if (carried) return isPrivateOrLocalV4(carried);
  if (isLocalUseNat64(groups) || isTeredo(groups)) return true;
  // fc00::/7 (unique local) and fe80::/10 (link-local).
  return (groups[0] & 0xfe00) === 0xfc00 || (groups[0] & 0xffc0) === 0xfe80;
}

const EC2_METADATA_V6 = [0xfd00, 0xec2, 0, 0, 0, 0, 0, 0x254].join(':');

/** `169.254.0.0/16`, `fe80::/10` and `fd00:ec2::254`, including the IPv6 forms that carry an IPv4 address. */
export function isLinkLocalOrMetadataAddress(address: string): boolean {
  const normalized = normalizeAddress(address);
  const family = isIP(normalized);
  if (family === 4) return isLinkLocalV4(normalized);
  if (family !== 6) return false;

  const groups = expandIpv6(normalized);
  if (!groups) return true;
  const carried = carriedIpv4(groups);
  if (carried) return isLinkLocalV4(carried);
  if (isLocalUseNat64(groups) || isTeredo(groups)) return true;
  if ((groups[0] & 0xffc0) === 0xfe80) return true;
  return groups.join(':') === EC2_METADATA_V6;
}

function normalizeAddress(address: string): string {
  return address
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/%.*$/, '');
}

/**
 * The IPv4 address an IPv6 one is delivered to, for the forms a host, relay or gateway turns into
 * IPv4: mapped (`::ffff:0:0/96`), translated (`::ffff:0:0:0/96`), compatible (`::/96`, which holds
 * `::` and `::1` as 0.0.0.0 and 0.0.0.1), well-known NAT64 (`64:ff9b::/96`) and 6to4 (`2002::/16`).
 * Without this `[64:ff9b::a00:1]` reaches 10.0.0.1 on any network with a NAT64 gateway.
 */
function carriedIpv4(groups: number[]): string | null {
  const [a, b, c, d, e, f, g, h] = groups;
  const zeroHead = a === 0 && b === 0 && c === 0 && d === 0;
  if (zeroHead && e === 0 && (f === 0 || f === 0xffff)) return ipv4Of(g, h);
  if (zeroHead && e === 0xffff && f === 0) return ipv4Of(g, h);
  if (a === 0x64 && b === 0xff9b && c === 0 && d === 0 && e === 0 && f === 0) return ipv4Of(g, h);
  if (a === 0x2002) return ipv4Of(b, c);
  return null;
}

/**
 * The local-use NAT64 prefix, `64:ff9b:1::/48`. Where its IPv4 address sits depends on a prefix
 * length only the local network knows, so it cannot be read and is refused whole.
 */
function isLocalUseNat64(groups: number[]): boolean {
  return groups[0] === 0x64 && groups[1] === 0xff9b && groups[2] === 1;
}

/**
 * Teredo, `2001::/32`. It tunnels IPv6 through an IPv4 NAT, hides the IPv4 address it reaches by
 * inverting its bits, and no server has a use for it, so the whole prefix is refused.
 */
function isTeredo(groups: number[]): boolean {
  return groups[0] === 0x2001 && groups[1] === 0;
}

function ipv4Of(high: number, low: number): string {
  return `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`;
}

function isLinkLocalV4(address: string): boolean {
  const [a, b] = address.split('.').map(Number);
  return a === 169 && b === 254;
}

/** Only for an address `isIP` has already read as IPv6. */
function expandIpv6(address: string): number[] | null {
  let text = address;
  const v4Tail = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (v4Tail) {
    const [a, b, c, d] = v4Tail[1].split('.').map(Number);
    text = `${text.slice(0, -v4Tail[1].length)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head, tail] = text.split('::');
  const headGroups = head ? head.split(':') : [];
  const tailGroups = tail ? tail.split(':') : [];
  const missing = 8 - headGroups.length - tailGroups.length;
  if (text.includes('::') ? missing < 0 : missing !== 0) return null;
  const groups = [...headGroups, ...Array<string>(text.includes('::') ? missing : 0).fill('0'), ...tailGroups].map((group) => parseInt(group, 16));
  return groups.length === 8 && groups.every((group) => Number.isInteger(group) && group >= 0 && group <= 0xffff) ? groups : null;
}

function isPrivateOrLocalV4(address: string): boolean {
  const octets = address.split('.').map((part) => Number(part));
  if (octets.length !== 4 || octets.some((octet) => Number.isNaN(octet) || octet < 0 || octet > 255)) {
    return true;
  }

  if (octets[0] === 10) return true;
  if (octets[0] === 127) return true;
  if (octets[0] === 0) return true;
  if (octets[0] === 169 && octets[1] === 254) return true;
  if (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) return true;
  if (octets[0] === 192 && octets[1] === 168) return true;
  if (octets[0] === 100 && octets[1] >= 64 && octets[1] <= 127) return true;
  return octets[0] >= 224;
}
