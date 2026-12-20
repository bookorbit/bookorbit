import { Resolver, lookup } from 'node:dns/promises';
import { BadRequestException } from '@nestjs/common';
import { Agent, ProxyAgent, fetch as undiciFetch, type Dispatcher } from 'undici';
import type { NetworkProfile } from '@bookorbit/types';
import { hasNetworkProfile } from '@bookorbit/types';

import {
  LinkLocalAddressException,
  PrivateAddressException,
  ensureSafeUrl,
  isLinkLocalOrMetadataAddress,
  isPrivateOrLocalAddress,
  type SafeRemoteHostOptions,
} from './ssrf.utils';

export interface SafeFetchOptions extends SafeRemoteHostOptions {
  /** How to reach this source, where the default path does not work. */
  profile?: NetworkProfile | null;
  signal?: AbortSignal;
  /** Override Undici's header wait and body idle time for this request. The signal still bounds the whole request. */
  responseTimeoutMs?: number;
  /**
   * Close the resolve-twice window described below, for a caller whose URL came from a tracker
   * rather than from an operator. Costs an undici dispatcher on a path that would otherwise use
   * the global fetch, which is why it is asked for rather than assumed.
   */
  pinResolvedAddress?: boolean;
}

/**
 * Agents are pooled per profile so ordinary connection reuse still happens. Keyed on the profile
 * itself rather than on a host, because that is what decides the network path.
 */
const dispatchers = new Map<string, Dispatcher>();

/**
 * Fetch a URL the way BookOrbit is allowed to.
 *
 * Two paths, and they do not offer the same guarantee.
 *
 * With a profile, **the address checked is the address connected to**: the policy runs inside the
 * connect lookup, so there is one resolution and the connection uses exactly what it approved.
 *
 * Without a profile, pinning or a response timeout override, the request goes to the global `fetch` and the
 * only check is the `ensureSafeUrl` pre-flight above. That resolves the host, approves it, and
 * then hands the URL to `fetch`, which resolves it again, so a name answering publicly on the
 * first lookup and privately on the second reaches the private host anyway. The window is left
 * open deliberately: closing it means routing every caller through an undici dispatcher, which
 * changes name resolution for all outbound traffic, and the callers whose URLs come from a
 * tracker rather than from an operator are the narrow case rather than the rule.
 *
 * Those narrow callers ask for `pinResolvedAddress`, which takes the dispatcher path with no
 * profile configured and so gets the same one-resolution guarantee an operator profile gets.
 *
 * A profile changes only *how* the address is found and which egress carries the request. It never
 * relaxes what is allowed: whatever the resolver returns still has to pass the same policy.
 *
 * A redirect is never followed here, whatever `init.redirect` asks: a followed hop would reach its
 * host with no check at all. The 3xx comes back to the caller, whose next hop goes through
 * `safeFetch` again and is checked like the first. `redirect: 'error'` is kept as asked.
 */
export async function safeFetch(rawUrl: string, init: RequestInit = {}, options: SafeFetchOptions = {}): Promise<Response> {
  // A pre-flight so a bad host fails with a clear message rather than as a socket error, and so
  // a caller with no profile behaves exactly as it did before this existed.
  const url = await ensureSafeUrl(rawUrl, options);
  const request: RequestInit = { ...init, redirect: init.redirect === 'error' ? 'error' : 'manual' };

  const { responseTimeoutMs } = options;
  if (!hasNetworkProfile(options.profile) && !options.pinResolvedAddress && responseTimeoutMs === undefined) {
    return fetch(url, request);
  }

  let dispatcher = dispatcherFor(options);
  if (responseTimeoutMs !== undefined) {
    // Fetch ignores timeout fields on RequestInit. Set them at dispatch without changing the shared pool.
    dispatcher = dispatcher.compose(
      (dispatch) => (opts, handler) => dispatch({ ...opts, headersTimeout: responseTimeoutMs, bodyTimeout: responseTimeoutMs }, handler),
    );
  }
  // undici's own fetch, not the global one: the global fetch rejects a dispatcher built from this
  // package, because Node bundles a separate copy of undici and type-checks against its own.
  return undiciFetch(url.href, { ...(request as Record<string, unknown>), dispatcher } as never) as unknown as Promise<Response>;
}

export class TooManyRedirectsException extends BadRequestException {
  constructor() {
    super('Too many redirects');
  }
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * Whether a failure is `safeFetch` refusing where it was asked to go, rather than a network
 * fault: the pre-flight throws it directly, and the pinned connect lookup surfaces it as the
 * `cause` of a failed fetch. A retry will not change the answer.
 */
export function isRefusedDestination(error: unknown): error is Error {
  if (error instanceof BadRequestException) return true;
  return error instanceof Error && error.cause instanceof PrivateAddressException;
}

export interface SafeFetchRedirectOptions extends SafeFetchOptions {
  /** Redirects followed before the next one is refused. */
  maxRedirects: number;
}

/**
 * `safeFetch`, followed through redirects, for a URL a person or a remote service chose.
 *
 * Every hop is a fresh `safeFetch`, so each destination is checked like the first and, unless the
 * caller says otherwise, connected to at the address that was checked: a name that answers
 * publicly to the pre-flight and privately to the connection is refused rather than reached.
 *
 * Returns the first response that is not a redirect. A redirect that names no `Location` is such a
 * response, so the caller sees its status. A refused hop throws what `safeFetch` throws, and one
 * past `maxRedirects` throws `TooManyRedirectsException`.
 */
export async function safeFetchFollowingRedirects(
  rawUrl: string,
  init: RequestInit = {},
  { maxRedirects, ...options }: SafeFetchRedirectOptions,
): Promise<Response> {
  const pinned: SafeFetchOptions = { ...options, pinResolvedAddress: options.pinResolvedAddress ?? true };
  let current = rawUrl;
  for (let hop = 0; ; hop++) {
    const response = await safeFetch(current, init, pinned);
    if (!REDIRECT_STATUSES.has(response.status)) return response;

    const location = response.headers.get('location');
    if (!location) return response;
    await response.body?.cancel().catch(() => undefined);
    if (hop >= maxRedirects) throw new TooManyRedirectsException();

    try {
      current = new URL(location, current).href;
    } catch {
      throw new BadRequestException('Redirect URL is invalid');
    }
  }
}

/** Drop pooled agents, so a settings change is not served by a connection opened under the old one. */
export function forgetDispatchers(): void {
  for (const dispatcher of dispatchers.values()) void dispatcher.close();
  dispatchers.clear();
}

function dispatcherFor(options: SafeFetchOptions): Dispatcher {
  // An empty profile is a real case here: `pinResolvedAddress` wants the checked lookup without
  // asking for a different resolver or an egress, and that pools as its own agent.
  const profile = options.profile ?? {};
  const key = JSON.stringify({
    r: profile.resolvers ?? [],
    p: profile.proxyUrl ?? '',
    a: Boolean(options.allowPrivate),
    l: Boolean(options.blockLinkLocal),
  });
  const existing = dispatchers.get(key);
  if (existing) return existing;

  const connect = { lookup: buildLookup(profile, options) };
  const dispatcher: Dispatcher = profile.proxyUrl ? new ProxyAgent({ uri: profile.proxyUrl, connect }) : new Agent({ connect });

  dispatchers.set(key, dispatcher);
  return dispatcher;
}

type LookupCallback = (error: NodeJS.ErrnoException | null, addresses: Array<{ address: string; family: number }>) => void;

/**
 * The one resolution the connection actually uses, checked before it is handed back.
 *
 * A proxy resolves the destination itself, so when one is configured the name never reaches this
 * lookup: only the proxy's own host does. That is the honest trade of proxying, and it is why the
 * proxy address is validated when the profile is saved rather than only here.
 */
function buildLookup(profile: NetworkProfile, options: SafeFetchOptions) {
  return (hostname: string, _opts: unknown, callback: LookupCallback): void => {
    void resolveWith(profile, hostname)
      .then((addresses) => {
        if (addresses.length === 0) {
          callback(Object.assign(new Error(`Unable to resolve ${hostname}`), { code: 'ENOTFOUND' }), []);
          return;
        }
        if (options.blockLinkLocal && addresses.some((entry) => isLinkLocalOrMetadataAddress(entry.address))) {
          callback(Object.assign(new LinkLocalAddressException(), { code: 'EACCES' }) as NodeJS.ErrnoException, []);
          return;
        }
        if (!options.allowPrivate && addresses.some((entry) => isPrivateOrLocalAddress(entry.address))) {
          callback(Object.assign(new PrivateAddressException(), { code: 'EACCES' }) as NodeJS.ErrnoException, []);
          return;
        }
        callback(null, addresses);
      })
      .catch((error: unknown) => {
        callback(Object.assign(error instanceof Error ? error : new Error(String(error)), { code: 'ENOTFOUND' }), []);
      });
  };
}

async function resolveWith(profile: NetworkProfile, hostname: string): Promise<Array<{ address: string; family: number }>> {
  // With no resolver configured, the system one, which is what the request would have used anyway.
  // `Resolver` asks a DNS server directly and so never sees a hosts-file or mDNS name, which is
  // how a LAN source resolves; it is only correct where an operator asked for a specific server.
  if (!profile.resolvers || profile.resolvers.length === 0) {
    return systemLookup(hostname);
  }

  const resolver = new Resolver();
  resolver.setServers(profile.resolvers);

  // Both families, because a source may publish only one and a failure of the other is not an
  // error. Rejecting only when neither answered keeps a v4-only host reachable.
  const [v4, v6] = await Promise.allSettled([resolver.resolve4(hostname), resolver.resolve6(hostname)]);
  const addresses = [
    ...(v4.status === 'fulfilled' ? v4.value.map((address) => ({ address, family: 4 })) : []),
    ...(v6.status === 'fulfilled' ? v6.value.map((address) => ({ address, family: 6 })) : []),
  ];
  if (addresses.length === 0 && v4.status === 'rejected') throw v4.reason as Error;
  return addresses;
}

async function systemLookup(hostname: string): Promise<Array<{ address: string; family: number }>> {
  const resolved = await lookup(hostname, { all: true, verbatim: true });
  return resolved.map((entry) => ({ address: entry.address, family: entry.family }));
}
