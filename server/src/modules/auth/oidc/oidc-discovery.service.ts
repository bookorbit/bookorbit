import { BadRequestException, Injectable, InternalServerErrorException, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OidcErrorCode } from '@bookorbit/types';

import { ensureSafeUrl, PrivateAddressException } from '../../../common/utils/ssrf.utils';

const MAX_REDIRECTS = 5;
const OIDC_DISCOVERY_TIMEOUT_MS = 20_000;

export interface OidcDiscoveryDoc {
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  jwksUri: string;
  userinfoEndpoint?: string;
  endSessionEndpoint?: string;
  backchannelLogoutSupported: boolean;
}

interface CacheEntry {
  doc: OidcDiscoveryDoc;
  fetchedAt: number;
}

interface RawDiscoveryDoc {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  userinfo_endpoint?: string;
  end_session_endpoint?: string;
  backchannel_logout_supported?: boolean;
}

@Injectable()
export class OidcDiscoveryService {
  private readonly logger = new Logger(OidcDiscoveryService.name);
  private readonly cache = new Map<string, CacheEntry>();
  private readonly TTL: number;
  private readonly allowPrivateOidcIssuers: boolean;

  constructor(private readonly configService: ConfigService) {
    const isProduction = this.configService.get<string>('app.nodeEnv') === 'production';
    this.allowPrivateOidcIssuers = !isProduction || this.configService.get<boolean>('app.oidcAllowLocalIssuers') === true;
    this.TTL = this.configService.get<number>('oidcRuntime.discoveryCacheTtlMs') ?? 60 * 60 * 1000;
  }

  async getDiscoveryDoc(issuerUri: string): Promise<OidcDiscoveryDoc> {
    const normalized = issuerUri.replace(/\/$/, '');
    const cached = this.cache.get(normalized);

    if (cached && Date.now() - cached.fetchedAt < this.TTL) {
      return cached.doc;
    }

    let parsed: URL;
    try {
      parsed = await ensureSafeUrl(issuerUri, { allowLocal: this.allowPrivateOidcIssuers, allowPrivate: this.allowPrivateOidcIssuers });
    } catch (err) {
      if (err instanceof PrivateAddressException) {
        throw new BadRequestException({
          message: 'Issuer URL resolves to a private or local address. To allow private network OIDC providers, set OIDC_ALLOW_LOCAL_ISSUERS=true.',
          errorCode: OidcErrorCode.PRIVATE_ISSUER_ADDRESS,
        });
      }
      throw err;
    }

    const ssrfOpts = {
      allowLocal: this.allowPrivateOidcIssuers,
      allowPrivate: this.allowPrivateOidcIssuers,
      blockCleartextProtocols: parsed.protocol === 'https:',
    };

    const discoveryUrl = `${normalized}/.well-known/openid-configuration`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), OIDC_DISCOVERY_TIMEOUT_MS);

    try {
      let current = discoveryUrl;
      for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        const res = await fetch(current, { signal: controller.signal, redirect: 'manual' });
        if (res.status >= 300 && res.status < 400) {
          const location = res.headers.get('location');
          void res.body?.cancel().catch(() => undefined);
          if (!location) throw new Error(`That URL answered ${res.status} without saying where to go`);
          const absolute = new URL(location, current);
          const target = new URL(await ensureSafeUrl(absolute.href, ssrfOpts));
          if (target.origin !== parsed.origin) {
            throw new Error('Cross-origin redirect not allowed for OIDC discovery');
          }
          current = target.href;

          continue;
        }
        if (!res.ok) throw new BadRequestException(`Provider returned HTTP ${res.status}`);

        const raw = (await res.json()) as RawDiscoveryDoc;

        // P0-3: Validate issuer matches the URI we requested
        const rawIssuer = (raw.issuer ?? '').replace(/\/$/, '');
        if (rawIssuer !== normalized) {
          throw new Error(`Issuer mismatch: expected "${normalized}", got "${raw.issuer}"`);
        }

        // P0-4: Validate all endpoint URLs are SSRF-safe
        await Promise.all([
          ensureSafeUrl(raw.token_endpoint, ssrfOpts),
          ensureSafeUrl(raw.jwks_uri, ssrfOpts),
          raw.userinfo_endpoint ? ensureSafeUrl(raw.userinfo_endpoint, ssrfOpts) : Promise.resolve(),
          raw.end_session_endpoint ? ensureSafeUrl(raw.end_session_endpoint, ssrfOpts) : Promise.resolve(),
        ]);

        const doc: OidcDiscoveryDoc = {
          issuer: raw.issuer,
          authorizationEndpoint: raw.authorization_endpoint,
          tokenEndpoint: raw.token_endpoint,
          jwksUri: raw.jwks_uri,
          userinfoEndpoint: raw.userinfo_endpoint,
          endSessionEndpoint: raw.end_session_endpoint,
          backchannelLogoutSupported: raw.backchannel_logout_supported === true,
        };

        this.cache.set(normalized, { doc, fetchedAt: Date.now() });
        return doc;
      }
      throw new Error(`That provider link redirected more than ${MAX_REDIRECTS} times`);
    } catch (err) {
      const errorClass = err instanceof Error ? err.name : 'UnknownError';
      const errorMessage = err instanceof Error ? err.message : 'unknown error';
      this.logger.warn(
        `[auth.oidc_discovery] [fail] issuerUri=${normalized} errorClass=${errorClass} error="${errorMessage}" - discovery fetch failed`,
      );
      throw new InternalServerErrorException('Failed to reach OIDC provider');
    } finally {
      clearTimeout(timeout);
    }
  }
}
