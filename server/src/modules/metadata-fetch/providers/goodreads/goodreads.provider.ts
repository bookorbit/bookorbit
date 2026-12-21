import { Injectable, Logger } from '@nestjs/common';
import { MetadataCandidate, MetadataProviderKey } from '@bookorbit/types';

import { ProviderConfigService } from '../../../metadata-preferences/provider-config.service';
import { markProviderDegraded, markProviderFailed } from '../../../../common/provider-cache/provider-call-context';
import type { ProviderCacheSpec } from '../../../../common/provider-cache/provider-cache-spec';
import { sanitizeLogValue } from '../../../../common/utils/log-sanitize.utils';
import { fetchWithThrottle } from '../../fetch-with-throttle';
import { ProviderThrottleError } from '../../provider-throttle.error';
import { IdentifiableProvider } from '../metadata-provider';
import { PROVIDER_BUDGETS_MS, PROVIDER_DELAYS_MS, PROVIDER_LIMITS, PROVIDER_RETRY, PROVIDER_TIMEOUT_MS } from '../provider-constants';
import { MetadataSearchParams } from '../metadata-search-params';
import { pickSearchInputs, providerCacheContext } from '../provider-cache';
import { buildRequestSignal, createSearchDeadline, rethrowWithPartialCandidates, SearchDeadline, sleep } from '../provider-utils';
import { mapGoodreadsApolloState, mapGoodreadsAutocompleteItem } from './goodreads.mapper';
import { GoodreadsAutocompleteItem, GoodreadsNextData } from './goodreads.types';

const HEADERS: HeadersInit = {
  'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
  'accept-language': 'en-US,en;q=0.9',
};
const JSON_HEADERS: HeadersInit = {
  'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  accept: 'application/json,text/plain,*/*',
  'accept-language': 'en-US,en;q=0.9',
};
type GoodreadsFetchOp = 'search' | 'search-autocomplete' | 'search-by-isbn' | 'lookup';

/** `blocked` gates every page until the challenge clears; `unavailable` is specific to one request. */
type GoodreadsFetchOutcome = 'ok' | 'blocked' | 'unavailable';

interface GoodreadsHtmlFetch {
  html: string | null;
  outcome: GoodreadsFetchOutcome;
  retryable?: boolean;
}

interface GoodreadsFetchContext {
  deadline: SearchDeadline;
  query?: string;
  providerId?: string;
}

@Injectable()
export class GoodreadsProvider implements IdentifiableProvider {
  readonly key = MetadataProviderKey.GOODREADS;
  readonly label = 'Goodreads';
  readonly identifiable = true as const;
  readonly coverShape = 'portrait' as const;

  private readonly logger = new Logger(GoodreadsProvider.name);

  readonly cache: ProviderCacheSpec<MetadataSearchParams> = {
    version: 2,
    trustEmpty: false,
    context: async () => providerCacheContext((await this.providerConfig.getConfig()).goodreads.enabled),
    // An ISBN picks the query, but title and author still rank what autocomplete returns for it.
    describeSearch: (params) => ({ inputs: pickSearchInputs(params, ['title', 'author', 'isbn']) }),
    // Only the blocked fallback reads the search fields, and it is never cached.
    describeLookup: (providerId) => ({ inputs: { id: providerId } }),
  };

  constructor(private readonly providerConfig: ProviderConfigService) {}

  async search(params: MetadataSearchParams): Promise<MetadataCandidate[]> {
    const { enabled } = await this.providerConfig.getConfig().then((c) => c.goodreads);
    if (!enabled) return [];

    // The budget is what makes retrying transient failures safe: it cancels whatever is still in
    // flight and leaves the caller holding the candidates already assembled, instead of letting a
    // run of retries push the whole search past the hard provider timeout and lose everything.
    const deadline = createSearchDeadline(PROVIDER_BUDGETS_MS.GOODREADS_SEARCH, params.signal);
    try {
      const targets = await this.searchTargets(params, deadline);

      // Try the detail scrape first, since it is the only source of a full description. A page that
      // loads but fails to parse, or one that is briefly unavailable, only costs this one book.
      const results: MetadataCandidate[] = [];
      try {
        const limitedTargets = targets.slice(0, PROVIDER_LIMITS.GOODREADS_MAX_RESULTS);
        for (let index = 0; index < limitedTargets.length; index++) {
          const target = limitedTargets[index];
          let candidate: MetadataCandidate | null = null;
          let autocompleteCandidate: MetadataCandidate | null = null;
          let blocked = false;
          if (!deadline.expired()) {
            if (results.length > 0) await sleep(PROVIDER_DELAYS_MS.GOODREADS_BETWEEN_REQUESTS, deadline.signal).catch(() => undefined);
            // The pause between requests spends budget, so re-check before committing to a fetch.
            if (!deadline.expired()) {
              const detail = await this.fetchBook(target.id, deadline);
              candidate = detail.candidate;
              blocked = detail.outcome === 'blocked';
            }
          }
          if (!candidate && target.item) {
            markProviderDegraded('goodreads.search: autocomplete summary in place of detail');
            autocompleteCandidate = mapGoodreadsAutocompleteItem(target.item, target.id);
            candidate = autocompleteCandidate;
          }
          if (candidate) results.push(candidate);
          else markProviderDegraded('goodreads.search: book skipped');
          if (blocked) {
            // Goodreads keeps autocomplete available while WAF gates HTML pages. Keep the source
            // useful with summary candidates instead of putting the whole provider in cooldown.
            if (!autocompleteCandidate) throw blockedError();
            markProviderDegraded('goodreads.search: blocked, remaining books from autocomplete');
            for (const remaining of limitedTargets.slice(index + 1)) {
              if (!remaining.item) continue;
              const fallback = mapGoodreadsAutocompleteItem(remaining.item, remaining.id);
              if (fallback) results.push(fallback);
            }
            break;
          }
        }
      } catch (err) {
        rethrowWithPartialCandidates(err, results);
      }

      return results;
    } finally {
      deadline.dispose();
    }
  }

  async lookupById(providerId: string, signal?: AbortSignal, params?: MetadataSearchParams): Promise<MetadataCandidate | null> {
    const { enabled } = await this.providerConfig.getConfig().then((c) => c.goodreads);
    if (!enabled) return null;

    const deadline = createSearchDeadline(PROVIDER_BUDGETS_MS.GOODREADS_SEARCH, signal);
    try {
      const { candidate, outcome } = await this.fetchBook(providerId, deadline);
      if (outcome === 'blocked') {
        markProviderDegraded('goodreads.lookup: blocked, autocomplete fallback');
        if (!params) throw blockedError();
        const targets = await this.searchAutocompleteTargets(params, deadline);
        const matchingItem = targets.find((target) => target.id === providerId)?.item;
        return matchingItem ? mapGoodreadsAutocompleteItem(matchingItem, providerId) : null;
      }
      return candidate;
    } finally {
      deadline.dispose();
    }
  }

  private async searchTargets(params: MetadataSearchParams, deadline: SearchDeadline): Promise<GoodreadsSearchTarget[]> {
    const autocompleteTargets = await this.searchAutocompleteTargets(params, deadline);
    if (autocompleteTargets.length > 0) return autocompleteTargets;
    if (deadline.expired()) return [];

    if (params.isbn) {
      const id = await this.findIdByIsbn(params.isbn, deadline);
      return id ? [{ id }] : [];
    }

    const query = [params.title, params.author].filter(Boolean).join(' ');
    if (!query.trim()) return [];

    // Goodreads search pages are frequently gated behind WAF challenges.
    // Prefer the JSON autocomplete endpoint, then fall back to HTML scraping.
    const searchUrl = `https://www.goodreads.com/search?q=${encodeURIComponent(query)}&search_type=books`;
    const { html } = await this.fetchHtml(searchUrl, 'search', { query, deadline });
    const ids = html ? extractBookIds(html, params.title, PROVIDER_LIMITS.GOODREADS_MAX_RESULTS) : [];
    return ids.map((id) => ({ id }));
  }

  private async searchAutocompleteTargets(params: MetadataSearchParams, deadline: SearchDeadline): Promise<GoodreadsSearchTarget[]> {
    const autocompleteItems: GoodreadsAutocompleteItem[] = [];
    for (const autocompleteQuery of buildAutocompleteQueries(params)) {
      if (deadline.expired()) break;
      const autocompleteUrl = `https://www.goodreads.com/book/auto_complete?format=json&q=${encodeURIComponent(autocompleteQuery)}`;
      const autocomplete = await this.fetchJson<GoodreadsAutocompleteItem[]>(
        autocompleteUrl,
        'search-autocomplete',
        autocompleteQuery,
        undefined,
        deadline.signal,
      );
      if (Array.isArray(autocomplete)) autocompleteItems.push(...autocomplete);
      else if (autocomplete !== null) markProviderFailed('goodreads.search-autocomplete: response not a list');
    }
    return rankAutocompleteItems(autocompleteItems, params, PROVIDER_LIMITS.GOODREADS_MAX_RESULTS);
  }

  private async findIdByIsbn(isbn: string, deadline: SearchDeadline): Promise<string | null> {
    const { html } = await this.fetchHtml(`https://www.goodreads.com/book/isbn/${isbn}`, 'search-by-isbn', { query: isbn, deadline });
    if (!html) return null;
    return (
      html.match(/property="og:url"\s+content="[^"]*\/book\/show\/(\d+)/)?.[1] ??
      html.match(/<link[^>]+rel="canonical"[^>]+href="[^"]*\/book\/show\/(\d+)/)?.[1] ??
      null
    );
  }

  // `outcome` reports why the detail page did not yield a candidate, independent of whether it
  // parsed. The caller uses it to tell a bot challenge, which gates every page until it is solved,
  // apart from a page that was briefly unavailable or simply did not map.
  private async fetchBook(
    bookId: string,
    deadline: SearchDeadline,
  ): Promise<{ candidate: MetadataCandidate | null; outcome: GoodreadsFetchOutcome }> {
    const url = `https://www.goodreads.com/book/show/${bookId}`;
    const { html, outcome } = await this.fetchHtml(url, 'lookup', { providerId: bookId, deadline });
    if (!html) return { candidate: null, outcome };
    const nextData = extractNextData(html);
    const state = nextData?.props?.pageProps?.apolloState;
    const candidate = state ? mapGoodreadsApolloState(state, bookId) : null;
    if (!candidate) markProviderDegraded('goodreads.lookup: book page did not parse');
    return { candidate, outcome: 'ok' };
  }

  /**
   * Retries a page Goodreads reports as temporarily unavailable. Its rate limiter answers with a
   * bare 503 that clears within seconds, so the same URL usually succeeds on a second or third try;
   * a bot challenge or a missing page is returned as-is, since neither improves by asking again.
   */
  private async fetchHtml(url: string, op: GoodreadsFetchOp, context: GoodreadsFetchContext): Promise<GoodreadsHtmlFetch> {
    const backoffs = PROVIDER_RETRY.GOODREADS_TRANSIENT_BACKOFF_MS;
    let last: GoodreadsHtmlFetch = { html: null, outcome: 'unavailable' };

    for (let attempt = 0; attempt < PROVIDER_RETRY.GOODREADS_TRANSIENT_ATTEMPTS; attempt++) {
      if (attempt > 0) {
        const backoff = backoffs[Math.min(attempt - 1, backoffs.length - 1)];
        if (context.deadline.expired()) break;
        await sleep(backoff, context.deadline.signal).catch(() => undefined);
        if (context.deadline.expired()) break;
      }

      last = await this.attemptHtml(url, op, context, attempt + 1);
      if (last.outcome !== 'unavailable' || !last.retryable) return last;
    }

    return last;
  }

  private async attemptHtml(url: string, op: GoodreadsFetchOp, context: GoodreadsFetchContext, attempt: number): Promise<GoodreadsHtmlFetch> {
    const safeQuery = context.query ? sanitizeLogValue(context.query) : undefined;
    const safeProviderId = context.providerId ? sanitizeLogValue(context.providerId) : undefined;
    const suffix = `${safeQuery ? ` query="${safeQuery}"` : ''}${safeProviderId ? ` providerId="${safeProviderId}"` : ''}${attempt > 1 ? ` attempt=${attempt}` : ''}`;
    const startedAt = Date.now();
    this.logger.log(`[goodreads] [start] op=${op}${suffix}`);
    try {
      const res = await fetchWithThrottle(url, {
        headers: HEADERS,
        signal: buildRequestSignal(PROVIDER_TIMEOUT_MS.SCRAPE, context.deadline.signal),
      });
      if (!res.ok) {
        const retryable = isTransientStatus(res.status);
        this.logger.warn(
          `[goodreads] [fail] op=${op}${suffix} status=${res.status} durationMs=${Date.now() - startedAt} message="${retryable ? 'temporarily unavailable' : 'non-ok response'}"`,
        );
        return { html: null, outcome: isDurableBlockStatus(res.status) ? 'blocked' : 'unavailable', retryable };
      }
      const html = await res.text();
      if (isWafChallenge(res.status, html)) {
        markProviderDegraded(`goodreads.${op}: bot challenge`);
        this.logger.warn(`[goodreads] [fail] op=${op}${suffix} status=${res.status} durationMs=${Date.now() - startedAt} message="bot challenge"`);
        return { html: null, outcome: 'blocked' };
      }
      this.logger.log(`[goodreads] [end] op=${op}${suffix} status=${res.status} durationMs=${Date.now() - startedAt}`);
      return { html, outcome: 'ok' };
    } catch (err) {
      if (err instanceof ProviderThrottleError) {
        this.logger.warn(`[goodreads] [fail] op=${op}${suffix} durationMs=${Date.now() - startedAt} message="throttled"`);
        throw err;
      }
      markProviderFailed(`goodreads.${op}: request failed`);
      this.logger.warn(
        `[goodreads] [fail] op=${op}${suffix} durationMs=${Date.now() - startedAt} message="${err instanceof Error ? err.message : String(err)}"`,
      );
      return { html: null, outcome: 'unavailable' };
    }
  }

  private async fetchJson<T>(url: string, op: GoodreadsFetchOp, query?: string, providerId?: string, signal?: AbortSignal): Promise<T | null> {
    const safeQuery = query ? sanitizeLogValue(query) : undefined;
    const safeProviderId = providerId ? sanitizeLogValue(providerId) : undefined;
    const startedAt = Date.now();
    this.logger.log(
      `[goodreads] [start] op=${op}${safeQuery ? ` query="${safeQuery}"` : ''}${safeProviderId ? ` providerId="${safeProviderId}"` : ''}`,
    );
    try {
      const res = await fetchWithThrottle(url, { headers: JSON_HEADERS, signal: buildRequestSignal(PROVIDER_TIMEOUT_MS.SCRAPE, signal) });
      if (!res.ok) {
        this.logger.warn(
          `[goodreads] [fail] op=${op}${safeQuery ? ` query="${safeQuery}"` : ''}${safeProviderId ? ` providerId="${safeProviderId}"` : ''} status=${res.status} durationMs=${Date.now() - startedAt} message="non-ok response"`,
        );
        return null;
      }
      const body = (await res.json()) as T;
      this.logger.log(
        `[goodreads] [end] op=${op}${safeQuery ? ` query="${safeQuery}"` : ''}${safeProviderId ? ` providerId="${safeProviderId}"` : ''} status=${res.status} durationMs=${Date.now() - startedAt}`,
      );
      return body;
    } catch (err) {
      if (err instanceof ProviderThrottleError) {
        this.logger.warn(
          `[goodreads] [fail] op=${op}${safeQuery ? ` query="${safeQuery}"` : ''}${safeProviderId ? ` providerId="${safeProviderId}"` : ''} durationMs=${Date.now() - startedAt} message="throttled"`,
        );
        throw err;
      }
      markProviderFailed(`goodreads.${op}: unusable response`);
      this.logger.warn(
        `[goodreads] [fail] op=${op}${safeQuery ? ` query="${safeQuery}"` : ''}${safeProviderId ? ` providerId="${safeProviderId}"` : ''} durationMs=${Date.now() - startedAt} message="${err instanceof Error ? err.message : String(err)}"`,
      );
      return null;
    }
  }
}

type GoodreadsSearchTarget = { id: string; item?: GoodreadsAutocompleteItem };

function extractNextData(html: string): GoodreadsNextData | null {
  const match = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!match?.[1]) return null;
  try {
    return JSON.parse(match[1]) as GoodreadsNextData;
  } catch {
    return null;
  }
}

// AWS WAF serves a JavaScript token challenge with a 202 status instead of the
// real page. A plain fetch cannot solve it, so treat it as a failed fetch.
function isWafChallenge(status: number, html: string): boolean {
  return status === 202 || /awsWafCookieDomainList|AwsWafIntegration|id=["']challenge-container["']/.test(html);
}

// Goodreads sheds load with a bare 503 and no Retry-After. 429 never reaches here: fetchWithThrottle
// turns it into a ProviderThrottleError so the shared cooldown owns it.
function isTransientStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 500 || status === 502 || status === 503 || status === 504;
}

function isDurableBlockStatus(status: number): boolean {
  return status === 401 || status === 403;
}

/**
 * A bot challenge gates every page until it is solved, and a plain fetch cannot solve it. Carrying
 * on would spend a whole bulk run hammering a wall, which is also what keeps the challenge up, so
 * hand it to the shared cooldown and let the other providers answer until it lifts.
 */
function blockedError(): ProviderThrottleError {
  return new ProviderThrottleError(undefined, 'bot challenge');
}

function buildAutocompleteQueries(params: MetadataSearchParams): string[] {
  const isbn = params.isbn?.trim();
  if (isbn) return [isbn];
  const title = params.title?.trim();
  const author = params.author?.trim();
  const queries = title ? [title, [title, author].filter(Boolean).join(' ')] : [author ?? ''];
  return [...new Set(queries.filter((q) => q.trim().length > 0))];
}

interface RankableEntry {
  id: string;
  text: string;
  title?: string;
  author?: string;
  ratingsCount?: number;
  item?: GoodreadsAutocompleteItem;
}

function extractBookIds(html: string, titleHint: string | undefined, limit: number): string[] {
  const seen = new Set<string>();
  const entries: RankableEntry[] = [];

  // from_srp=true only appears on actual search result links, not nav/sidebar
  const pattern = /href="(\/book\/show\/[^"]+)"/g;
  let m: RegExpExecArray | null;
  while ((m = pattern.exec(html)) !== null) {
    const href = m[1];
    if (!href.includes('from_srp=true')) continue;
    const idMatch = /\/book\/show\/(\d+)([^?]*)/.exec(href);
    if (!idMatch) continue;
    const id = idMatch[1];
    if (seen.has(id)) continue;
    seen.add(id);
    entries.push({ id, text: idMatch[2] ?? '' });
  }

  return rankEntries(entries, titleHint, limit).map((entry) => entry.id);
}

function rankAutocompleteItems(payload: GoodreadsAutocompleteItem[] | null, params: MetadataSearchParams, limit: number): GoodreadsSearchTarget[] {
  if (!Array.isArray(payload) || payload.length === 0) return [];

  const seen = new Set<string>();
  const entries: RankableEntry[] = [];
  for (const item of payload) {
    const id = getAutocompleteBookId(item);
    if (!id || seen.has(id)) continue;
    seen.add(id);

    const text = [item.bookUrl ?? '', item.title ?? '', item.bookTitleBare ?? ''].join(' ');
    entries.push({
      id,
      text,
      title: item.bookTitleBare ?? item.title,
      author: getAutocompleteAuthor(item),
      ratingsCount: parseRatingsCount(item.ratingsCount),
      item,
    });
  }

  return rankEntries(entries, params.title, limit, params.author).map((entry) => ({ id: entry.id, item: entry.item }));
}

function getAutocompleteBookId(item: GoodreadsAutocompleteItem): string | null {
  const direct = typeof item.bookId === 'number' ? String(item.bookId) : item.bookId;
  if (direct && /^\d+$/.test(direct)) return direct;

  const fromUrl = item.bookUrl?.match(/\/book\/show\/(\d+)/)?.[1];
  return fromUrl ?? null;
}

function getAutocompleteAuthor(item: GoodreadsAutocompleteItem): string | undefined {
  if (typeof item.author === 'string') return item.author;
  return item.author?.name;
}

function parseRatingsCount(value: string | number | undefined): number | undefined {
  if (value == null) return undefined;
  const normalized = typeof value === 'string' ? value.replace(/,/g, '') : value;
  const parsed = typeof normalized === 'string' ? parseInt(normalized, 10) : Math.round(normalized);
  return Number.isNaN(parsed) || parsed < 0 ? undefined : parsed;
}

function rankEntries(entries: RankableEntry[], titleHint: string | undefined, limit: number, authorHint?: string): RankableEntry[] {
  return entries
    .map((entry, index) => ({ entry, index, score: scoreRankedEntry(entry, titleHint, authorHint) }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, limit)
    .map(({ entry }) => entry);
}

function scoreRankedEntry(
  entry: { text: string; title?: string; author?: string; ratingsCount?: number },
  titleHint: string | undefined,
  authorHint?: string,
): number {
  let score = 0;
  const title = normalizeSearchText(entry.title ?? entry.text);
  const queryTitle = titleHint ? normalizeSearchText(titleHint) : '';

  if (queryTitle) {
    if (title === queryTitle) score += 100;
    else if (title.startsWith(queryTitle)) score += 70;
    else if (queryTitle.startsWith(title)) score += 55;
    else if (title.includes(queryTitle)) score += 45;
    else score += titleOverlapScore(queryTitle, title);
  }

  const queryAuthor = authorHint ? normalizeSearchText(authorHint) : '';
  const author = entry.author ? normalizeSearchText(entry.author) : '';
  if (queryAuthor && author) {
    if (author === queryAuthor || author.includes(queryAuthor) || queryAuthor.includes(author)) score += 30;
    else score += authorOverlapScore(queryAuthor, author);
  }

  if (entry.ratingsCount) score += Math.min(Math.log10(entry.ratingsCount + 1) * 3, 20);
  if (isDerivativeResult(entry.title ?? entry.text)) score -= 80;

  return score;
}

function titleOverlapScore(queryTitle: string, title: string): number {
  const queryTokens = tokenizeSearchText(queryTitle);
  if (!queryTokens.length) return 0;
  const titleTokens = new Set(tokenizeSearchText(title));
  return (queryTokens.filter((token) => titleTokens.has(token)).length / queryTokens.length) * 30;
}

function authorOverlapScore(queryAuthor: string, author: string): number {
  const queryTokens = tokenizeSearchText(queryAuthor).filter((token) => token.length > 1);
  if (!queryTokens.length) return 0;
  const authorTokens = new Set(tokenizeSearchText(author));
  return (queryTokens.filter((token) => authorTokens.has(token)).length / queryTokens.length) * 15;
}

function isDerivativeResult(value: string): boolean {
  return /\b(summary|study guide|analysis|book analysis|reading guide|literature guide|workbook|digest|breakdown|companion)\b/i.test(value);
}

function normalizeSearchText(value: string): string {
  return value
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenizeSearchText(value: string): string[] {
  return value.split(' ').filter((token) => token.length > 1);
}

// Discovery asks the same site and must look and back off the same way.
export {
  HEADERS as GOODREADS_HTML_HEADERS,
  JSON_HEADERS as GOODREADS_JSON_HEADERS,
  blockedError as goodreadsBlockedError,
  isWafChallenge as isGoodreadsWafChallenge,
};
