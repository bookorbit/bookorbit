/**
 * BookOrbit REST client. Auth flow:
 *
 *   POST /auth/login {username, password, clientKind:'native', deviceLabel}  -> full credentials
 *   POST /auth/refresh {refreshToken}                                        -> rotated credentials
 *
 * The access token is sent as `Authorization: Bearer <token>`. Because login
 * is issued with `clientKind: 'native'`, the refresh token comes back in the
 * response body (not just a cookie), so we can persist it and reuse it across
 * runs. Each successful refresh *rotates* the session's refresh token and
 * slides its 7-day lifetime, so an hourly cron keeps one session alive forever
 * instead of logging in every hour.
 *
 * Token flow per client instance, in order:
 *   1. reuse an in-memory access token if still valid (< 30 s from expiry),
 *   2. exchange a persisted refresh token for fresh credentials,
 *   3. fall back to a full login (first run, expired session, revoked token).
 * On any 401 from the API we re-enter that flow once and retry the request.
 */

import { loadSessionFile, saveSessionFile } from './session-store.js';
import type { AnnotationHubItem, AnnotationHubResponse, AnnotationListResponse, LoginResponse, TokenCredentials } from './types.js';

const REQUEST_TIMEOUT_MS = 30_000;
const TOKEN_SKEW_MS = 30_000;

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
    public readonly body?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

interface RequestOptions {
  method?: 'GET' | 'POST';
  body?: unknown;
}

export interface ClientOptions {
  /** BookOrbit API key (`bok_...`). When set, no login or refresh happens. */
  apiKey?: string;
  /** Path to the persisted session file (opaque JSON, mode 0600). */
  sessionFile?: string;
  /** Label shown in BookOrbit's Sessions list for this device. */
  deviceLabel?: string;
}

export class BookOrbitClient {
  private readonly baseUrl: string;
  private readonly apiKey?: string;
  private readonly sessionFile?: string;
  private readonly deviceLabel: string;
  private accessToken: string | null = null;
  private tokenExpiresAt: number | null = null;
  private sessionBusy: Promise<void> | null = null;

  constructor(
    base: string,
    private readonly username: string,
    private readonly password: string,
    options: ClientOptions = {},
  ) {
    this.baseUrl = `${base.replace(/\/+$/, '')}/api/v1`;
    this.apiKey = options.apiKey?.trim() || undefined;
    this.sessionFile = options.sessionFile;
    this.deviceLabel = options.deviceLabel ?? 'bookorbit-to-obsidian sync';
  }

  /* ------------------------------------------------------------------ */
  /* Session management                                                  */
  /* ------------------------------------------------------------------ */

  /** Ensure we hold a usable access token: in-memory -> refresh -> login. */
  async ensureSession(force = false): Promise<void> {
    if (this.sessionBusy) return this.sessionBusy;
    this.sessionBusy = this.doEnsureSession(force).finally(() => {
      this.sessionBusy = null;
    });
    return this.sessionBusy;
  }

  private async doEnsureSession(force = false): Promise<void> {
    if (this.apiKey) return;
    if (!force && this.accessToken && this.tokenExpiresAt !== null && Date.now() < this.tokenExpiresAt - TOKEN_SKEW_MS) {
      return;
    }
    if (this.sessionFile) {
      const stored = await loadSessionFile(this.sessionFile);
      if (stored && stored.serverUrl === this.baseUrl && stored.username === this.username) {
        // Reuse the persisted access token when it is still valid (avoids a
        // refresh call on every run, and keeps the session alive regardless).
        const exp = Date.parse(stored.accessTokenExpiresAt);
        if (!force && Number.isFinite(exp) && exp > Date.now() + TOKEN_SKEW_MS) {
          this.accessToken = stored.accessToken;
          this.tokenExpiresAt = exp;
          return;
        }
        if (stored.refreshToken) {
          try {
            await this.exchangeRefresh(stored.refreshToken);
            return;
          } catch (error) {
            // Only a rejected token warrants a fresh login. A 5xx, timeout or
            // network failure must not replace a session that may still be valid.
            if (!(error instanceof ApiError && (error.status === 401 || error.status === 403))) throw error;
          }
        }
      }
    }
    await this.login();
  }

  private async login(): Promise<void> {
    const { res, text } = await this.fetchText('/auth/login', {
      method: 'POST',
      body: {
        username: this.username,
        password: this.password,
        clientKind: 'native',
        deviceLabel: this.deviceLabel,
      },
    });
    if (!res.ok) {
      throw new ApiError(`Login failed (${res.status}). Check BOOKORBIT_URL / credentials.`, res.status);
    }
    const data = JSON.parse(text) as LoginResponse;
    if (!data.accessToken || !data.refreshToken) {
      throw new ApiError('Login succeeded but no tokens were returned (server too old for native mode?).');
    }
    await this.applyCredentials(data);
  }

  private async exchangeRefresh(refreshToken: string): Promise<void> {
    const { res, text } = await this.fetchText('/auth/refresh', {
      method: 'POST',
      body: { refreshToken },
    });
    if (!res.ok) {
      throw new ApiError(`Refresh failed (${res.status}).`, res.status);
    }
    await this.applyCredentials(JSON.parse(text) as TokenCredentials);
  }

  private async applyCredentials(creds: TokenCredentials): Promise<void> {
    this.accessToken = creds.accessToken;
    const exp = Date.parse(creds.accessTokenExpiresAt);
    this.tokenExpiresAt = Number.isFinite(exp) ? exp : null;
    if (this.sessionFile) {
      await saveSessionFile(this.sessionFile, { ...creds, serverUrl: this.baseUrl, username: this.username });
    }
  }

  /* ------------------------------------------------------------------ */
  /* Request plumbing                                                    */
  /* ------------------------------------------------------------------ */

  /** Fetch and read the full body under one timeout, including the read phase. */
  private async fetchText(path: string, opts: RequestOptions): Promise<{ res: Response; text: string }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const headers: Record<string, string> = { Accept: 'application/json' };
      if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
      const token = this.apiKey ?? this.accessToken;
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await fetch(`${this.baseUrl}${path}`, {
        method: opts.method ?? 'GET',
        headers,
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        signal: controller.signal,
      });
      return { res, text: await res.text() };
    } finally {
      clearTimeout(timer);
    }
  }

  private async requestText(path: string, opts: RequestOptions = {}, retried = false): Promise<string> {
    await this.ensureSession();
    const { res, text } = await this.fetchText(path, opts);
    if (res.status === 401 && !retried && !this.apiKey) {
      // Force a credential exchange. A token installed by an in-flight recovery
      // may already be valid, so do not wipe memory here.
      await this.ensureSession(true);
      return this.requestText(path, opts, true);
    }
    if (!res.ok) {
      throw new ApiError(`${opts.method ?? 'GET'} ${path} failed (${res.status})${text ? `: ${text.slice(0, 200)}` : ''}`, res.status, text);
    }
    return text;
  }

  private async getJSON<T>(path: string): Promise<T> {
    return JSON.parse(await this.requestText(path)) as T;
  }

  /* ------------------------------------------------------------------ */
  /* Annotations                                                         */
  /* ------------------------------------------------------------------ */

  /**
   * All active annotations across the library, paged through the annotation
   * hub (each item already carries its book title + author).
   */
  async listAllAnnotations(): Promise<AnnotationHubItem[]> {
    const items: AnnotationHubItem[] = [];
    const pageSize = 100;
    let expectedTotal: number | null = null;
    // Guard against a server that keeps reporting a stale total. 1,000 pages is
    // 100k highlights, well beyond a normal library, and still bounded.
    for (let page = 1; page <= 1000; page += 1) {
      const res = await this.getJSON<AnnotationHubResponse>(`/annotations?page=${page}&pageSize=${pageSize}`);
      if (expectedTotal === null) expectedTotal = res.total;
      else if (res.total !== expectedTotal) {
        throw new ApiError('Annotation total changed during pagination; refusing a partial export.');
      }
      items.push(...res.items);
      if (items.length >= expectedTotal) return items;
      if (res.items.length === 0) {
        throw new ApiError('Annotation pagination returned an empty page before the reported total.');
      }
    }
    throw new ApiError('Annotation export exceeded the 1000-page limit; refusing a partial export.');
  }

  /**
   * The book an id currently names: itself when it exists, the target when it
   * was merged away, or null on a plain 404 (deleted or no longer visible).
   */
  async resolveBookId(bookId: number): Promise<number | null> {
    try {
      await this.getJSON(`/books/${bookId}`);
      return bookId;
    } catch (error) {
      if (error instanceof ApiError && error.status === 404 && error.body) {
        try {
          const target = (JSON.parse(error.body) as { errorMeta?: { targetBookId?: unknown } }).errorMeta?.targetBookId;
          return typeof target === 'number' && Number.isInteger(target) ? target : null;
        } catch {
          return null;
        }
      }
      throw error;
    }
  }

  /** Number of active annotations on one book, for safe pruning. */
  async getBookAnnotationCount(bookId: number): Promise<number> {
    const res = await this.getJSON<AnnotationListResponse>(`/books/${bookId}/annotations?page=1&pageSize=1`);
    return res.total;
  }
}
