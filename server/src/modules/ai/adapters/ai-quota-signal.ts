/**
 * Reads a refusal for what it says about a usage quota: when the provider expects requests to go
 * through again, and whether it names a quota (a five-hour window, a daily or weekly limit, a proxy
 * cooling its accounts down) rather than a pace. Providers say this in headers, in body fields of
 * several shapes, or only in the message, so every place is read and the longest wait wins.
 */

export interface AiQuotaSignal {
  /** Seconds until the provider expects requests to go through again, when it says. */
  resetAfterSeconds?: number;
  /** The answer names a usage quota or window rather than a per-second or per-minute pace. */
  quota: boolean;
  /** The answer names money or a plan that has run out until someone acts: credit, balance, billing. */
  permanent: boolean;
}

/** Waits past this are noise, not a reset time. */
const MAX_RESET_SECONDS = 400 * 24 * 60 * 60;

const QUOTA_WORDS =
  /usage[_ ]?limit|quota|budget|spend(?:ing)?[_ ]?(?:limit|cap)|cool(?:ing)?[_ ]?down|per[_ ]?day|daily|weekly|monthly|(?:5|five)[- _]?h(?:ou)?r|session limit|tokens per day|user_(?:global|weekly)_rate_limited|limit will reset|regain access/i;

const PERMANENT_WORDS =
  /credit_balance_exhausted|insufficient[_ ]quota|organization_usage_limit_exceeded|usage_not_included|payment_required|insufficient_g1_credits_balance|exceeded_current_quota_error|credit balance|insufficient balance|\blimit: 0\b|arrearage/i;

const SECONDS_FIELDS = ['reset_seconds', 'resets_in_seconds', 'reset_after_seconds', 'retry_after_seconds', 'retry_after'];
const MOMENT_FIELDS = ['resets_at', 'reset_at'];

const UNIT_SECONDS: Record<string, number> = {
  ns: 1e-9,
  us: 1e-6,
  µs: 1e-6,
  ms: 1e-3,
  s: 1,
  sec: 1,
  secs: 1,
  second: 1,
  seconds: 1,
  m: 60,
  min: 60,
  mins: 60,
  minute: 60,
  minutes: 60,
  h: 3600,
  hr: 3600,
  hrs: 3600,
  hour: 3600,
  hours: 3600,
  d: 86_400,
  day: 86_400,
  days: 86_400,
};

/** A Go or protobuf duration: `18m39s`, `1h2m3.5s`, `539.477544ms`, `52s`. */
const COMPACT_DURATION = /^(?:\d+(?:\.\d+)?(?:ns|us|µs|ms|h|m|s))+$/;
const COMPACT_PART = /(\d+(?:\.\d+)?)(ns|us|µs|ms|h|m|s)/g;
/** One pair of "5 hours 52 minutes", "18 minutes", "2 hrs and 3 mins", read from where the last stopped. */
const PROSE_PART = /\s*(?:and\s+)?(\d+(?:\.\d+)?)\s*(days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b,?/iy;

/** A wait the message words relative to now: "try again in 6m0s", "will reset after 19h14m47s", "Please wait 5 hours 52 minutes". */
const RELATIVE_PHRASE = /\b(?:try again|retry|resets?|wait|available again)\s+(?:(?:in|after|for)\s+)?(\d[^;,()\n]*)/i;
/** A moment the message names with its zone: "resets at 2026-05-15T15:00:00Z", "regain access on 2026-09-01 at 00:00 UTC". */
const ABSOLUTE_PHRASE =
  /\b(?:resets?|regain|available|try again|retry|until)\b[^\d]{0,40}(\d{4}-\d{2}-\d{2})(?:T|\s+at\s+|\s+)(\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)\s*(Z|UTC|GMT|[+-]\d{2}:?\d{2})(?![\w:])/i;

export function compactDurationSeconds(text: string): number | undefined {
  const trimmed = text.trim();
  if (!COMPACT_DURATION.test(trimmed)) return undefined;
  let total = 0;
  for (const [, value, unit] of trimmed.matchAll(COMPACT_PART)) total += Number(value) * UNIT_SECONDS[unit];
  return total;
}

/** A wait in the words after "try again in": the first sentence only, and never a date. */
function proseDurationSeconds(text: string): number | undefined {
  const sentence = text.split(/\.(?:\s|$)/)[0] ?? '';
  if (/^\d{4}-\d{2}/.test(sentence)) return undefined;
  const compact = compactDurationSeconds(sentence.split(/\s/)[0] ?? '');
  if (compact !== undefined) return compact;
  // Only the pairs that open the phrase: "20 seconds or move to the 5 hour plan" is twenty seconds.
  const part = new RegExp(PROSE_PART.source, PROSE_PART.flags);
  let total = 0;
  let found = false;
  for (let match = part.exec(sentence); match; match = part.exec(sentence)) {
    total += Number(match[1]) * UNIT_SECONDS[match[2].toLowerCase()];
    found = true;
  }
  return found ? total : undefined;
}

/** Seconds from now to a moment given as epoch seconds, epoch milliseconds or a date with its zone. */
function secondsUntil(value: unknown, now: number): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (value > 1e12) return (value - now) / 1000;
    if (value > 1e9) return value - now / 1000;
    return undefined;
  }
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const text = value.trim();
  if (/^\d+(\.\d+)?$/.test(text)) return secondsUntil(Number(text), now);
  // A date without a zone is read in whatever zone this server is in, which the provider never meant.
  if (!/(Z|[+-]\d{2}:?\d{2})$/i.test(text)) return undefined;
  const at = Date.parse(text);
  return Number.isNaN(at) ? undefined : (at - now) / 1000;
}

/** A field that is a count of seconds, as a number or a numeric string. */
function seconds(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && /^\d+(\.\d+)?$/.test(value.trim())) return Number(value);
  return undefined;
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** `retry-after` as seconds or a date, and `retry-after-ms`. */
function retryAfterHeader(headers: Headers, now: number): number | undefined {
  const ms = Number(headers.get('retry-after-ms'));
  if (Number.isFinite(ms) && ms > 0) return ms / 1000;
  const raw = headers.get('retry-after');
  if (!raw) return undefined;
  const value = Number(raw);
  if (Number.isFinite(value) && value >= 0) return value;
  const date = Date.parse(raw);
  return Number.isNaN(date) ? undefined : (date - now) / 1000;
}

/** Google names a daily, weekly or monthly quota in its id, such as `GenerateRequestsPerDayPerProjectPerModel`. */
function isLongQuotaId(id: unknown): boolean {
  return typeof id === 'string' && /per(day|week|month)/i.test(id);
}

/**
 * Collects every wait the answer states. `body` is the parsed JSON, or undefined; `words` is the
 * provider's code, type and message together.
 */
export function quotaSignal(input: { headers?: Headers; body: unknown; words: string; now?: number }): AiQuotaSignal {
  const now = input.now ?? Date.now();
  const waits: number[] = [];
  const add = (value: number | undefined) => {
    if (value !== undefined && Number.isFinite(value) && value > 0 && value <= MAX_RESET_SECONDS) waits.push(value);
  };
  let quota = QUOTA_WORDS.test(input.words);
  const permanent = PERMANENT_WORDS.test(input.words);

  const headers = input.headers;
  if (headers) {
    add(retryAfterHeader(headers, now));
    // Claude subscriptions: the representative window's reset, as epoch seconds. Present only when a
    // plan limit answered, so its presence on a refusal also says this is a quota.
    const unified = headers.get('anthropic-ratelimit-unified-reset');
    if (unified) {
      add(secondsUntil(unified, now));
      quota = true;
    }
    const reset = headers.get('x-ratelimit-reset');
    if (reset) {
      const value = Number(reset);
      add(Number.isFinite(value) && value < 1e9 ? value : secondsUntil(reset, now));
    }
  }

  // The OpenAI-compatible Gemini endpoint wraps its error in an array.
  const root = Array.isArray(input.body) ? record(input.body[0]) : record(input.body);
  const error = record(root?.error) ?? root;
  for (const place of [root, error, record(error?.metadata)]) {
    if (!place) continue;
    for (const field of SECONDS_FIELDS) add(seconds(place[field]));
    for (const field of MOMENT_FIELDS) add(secondsUntil(place[field], now));
    if (typeof place.reset_time === 'string') add(compactDurationSeconds(place.reset_time) ?? secondsUntil(place.reset_time, now));
  }

  // Google: RetryInfo's delay, and Code Assist's ErrorInfo with the quota's own reset.
  const details = Array.isArray(error?.details) ? error.details : [];
  for (const item of details) {
    const detail = record(item);
    if (!detail) continue;
    if (typeof detail.retryDelay === 'string') add(compactDurationSeconds(detail.retryDelay));
    const metadata = record(detail.metadata);
    if (metadata) {
      if (typeof metadata.quotaResetDelay === 'string') add(compactDurationSeconds(metadata.quotaResetDelay));
      add(secondsUntil(metadata.quotaResetTimeStamp, now));
    }
    if (typeof detail.reason === 'string' && /quota_exhausted/i.test(detail.reason)) quota = true;
    const violations = Array.isArray(detail.violations) ? detail.violations : [];
    if (violations.some((violation) => isLongQuotaId(record(violation)?.quotaId))) quota = true;
  }

  const relative = RELATIVE_PHRASE.exec(input.words);
  if (relative) add(proseDurationSeconds(relative[1]));
  const absolute = ABSOLUTE_PHRASE.exec(input.words);
  if (absolute) {
    const zone = /^(utc|gmt)$/i.test(absolute[3]) ? 'Z' : absolute[3];
    add(secondsUntil(`${absolute[1]}T${absolute[2].length === 5 ? `${absolute[2]}:00` : absolute[2]}${zone}`, now));
  }

  const resetAfterSeconds = waits.length > 0 ? Math.ceil(Math.max(...waits)) : undefined;
  return { quota, permanent, ...(resetAfterSeconds !== undefined ? { resetAfterSeconds } : {}) };
}
