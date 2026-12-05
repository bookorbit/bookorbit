import { compactDurationSeconds, quotaSignal } from './ai-quota-signal';

const NOW = Date.parse('2026-12-01T22:57:31Z');
const signal = (input: { headers?: Record<string, string>; body?: unknown; words?: string }) =>
  quotaSignal({ headers: input.headers ? new Headers(input.headers) : undefined, body: input.body, words: input.words ?? '', now: NOW });

describe('compactDurationSeconds', () => {
  it.each([
    ['18m39s', 1119],
    ['1h48m39s', 6519],
    ['19h14m47s', 69_287],
    ['52s', 52],
    ['1.5s', 1.5],
    ['539.477544ms', 0.539477544],
  ])('reads %s', (text, seconds) => {
    expect(compactDurationSeconds(text)).toBeCloseTo(seconds, 6);
  });

  it.each(['', '18 minutes', '2026-05-15', 'soon', '5'])('leaves %j alone', (text) => {
    expect(compactDurationSeconds(text)).toBeUndefined();
  });
});

describe('quotaSignal', () => {
  it("reads CLIProxyAPI's cooldown: Retry-After, reset_seconds and reset_time agree", () => {
    expect(
      signal({
        headers: { 'retry-after': '1119' },
        body: {
          error: { code: 'model_cooldown', message: 'All credentials for model m are cooling down', reset_seconds: 1119, reset_time: '18m39s' },
        },
        words: 'model_cooldown All credentials for model m are cooling down',
      }),
    ).toEqual({ resetAfterSeconds: 1119, quota: true, permanent: false });
  });

  it("reads Codex's window from resets_in_seconds and resets_at", () => {
    const resetsAt = Math.floor(NOW / 1000) + 13_446;
    expect(
      signal({
        body: { error: { type: 'usage_limit_reached', message: 'The usage limit has been reached', resets_at: resetsAt, resets_in_seconds: 13_446 } },
        words: 'usage_limit_reached The usage limit has been reached',
      }),
    ).toEqual({ resetAfterSeconds: 13_446, quota: true, permanent: false });
  });

  it('takes the longest wait when the fields disagree, so a short hint never hides the reset', () => {
    expect(signal({ headers: { 'retry-after': '1' }, body: { error: { reset_seconds: 3600 } } }).resetAfterSeconds).toBe(3600);
  });

  it("reads a Claude subscription's reset header as epoch seconds, and calls it a quota", () => {
    const reset = String(Math.floor(NOW / 1000) + 7200);
    expect(signal({ headers: { 'anthropic-ratelimit-unified-reset': reset }, words: 'rate_limit_error' })).toEqual({
      resetAfterSeconds: 7200,
      quota: true,
      permanent: false,
    });
  });

  it("reads OpenRouter's x-ratelimit-reset as epoch milliseconds, and a small one as seconds", () => {
    expect(signal({ headers: { 'x-ratelimit-reset': String(NOW + 90_000) } }).resetAfterSeconds).toBe(90);
    expect(signal({ headers: { 'x-ratelimit-reset': '45' } }).resetAfterSeconds).toBe(45);
  });

  it("reads OpenRouter's budget reset in metadata", () => {
    const body = { error: { message: 'Key budget exceeded', metadata: { limit_source: 'openrouter_key_limit', resets_at: '2026-12-02T00:00:00Z' } } };
    expect(signal({ body }).resetAfterSeconds).toBe(3749);
  });

  it("reads Google's RetryInfo, Code Assist's quota reset, and a daily quota id", () => {
    const body = {
      error: {
        status: 'RESOURCE_EXHAUSTED',
        details: [
          { '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }] },
          { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '1s' },
          {
            '@type': 'type.googleapis.com/google.rpc.ErrorInfo',
            reason: 'QUOTA_EXHAUSTED',
            metadata: { quotaResetDelay: '19h14m47s', quotaResetTimeStamp: '2026-12-02T18:12:18Z' },
          },
        ],
      },
    };
    expect(signal({ body })).toEqual({ resetAfterSeconds: 69_287, quota: true, permanent: false });
  });

  it('calls a per-day quota id a quota even when the only time given is a misleading second', () => {
    const body = [{ error: { details: [{ violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }] }, { retryDelay: '1s' }] } }];
    expect(signal({ body })).toEqual({ resetAfterSeconds: 1, quota: true, permanent: false });
  });

  it.each([
    ['Rate limit reached for requests. Please try again in 1.422s.', 2],
    ['Please try again in 6m0s.', 360],
    ['Your quota will reset after 19h14m47s.', 69_287],
    ['You have exceeded your 5 hour session limits. Please wait 5 hours 52 minutes before trying again.', 21_120],
    ['Retry in 2 hrs and 3 mins', 7380],
    ['Please wait 20 seconds or move to the 5 hour plan.', 20],
  ])('reads a relative wait from %j', (words, seconds) => {
    expect(signal({ words }).resetAfterSeconds).toBe(seconds);
  });

  it.each([
    ['5-hour usage limit reached, resets at 2026-12-02T03:00:00Z (2056)', 14_549],
    ['You will regain access on 2026-12-02 at 00:00 UTC.', 3749],
    ['Usage limit resets 2026-12-02 01:00:00+02:00', 149],
  ])('reads a moment the message names with its zone: %j', (words, seconds) => {
    expect(signal({ words }).resetAfterSeconds).toBe(seconds);
  });

  it('ignores a date without a zone, which the server would read in its own', () => {
    expect(signal({ words: 'Usage limit reached for 5 hour. Your limit will reset at 2026-12-02 05:11:43' }).resetAfterSeconds).toBeUndefined();
  });

  it('ignores a date no reset word points at', () => {
    expect(signal({ words: 'Request 2026-12-02T05:00:00Z failed' }).resetAfterSeconds).toBeUndefined();
  });

  it('ignores waits in the past, zero, and absurd ones', () => {
    expect(
      signal({ headers: { 'retry-after': '0' }, body: { error: { resets_at: Math.floor(NOW / 1000) - 60 } } }).resetAfterSeconds,
    ).toBeUndefined();
    expect(signal({ body: { error: { reset_seconds: 10 ** 12 } } }).resetAfterSeconds).toBeUndefined();
  });

  it.each([
    'insufficient_quota You exceeded your current quota, please check your plan and billing details.',
    'credit_balance_exhausted',
    'organization_usage_limit_exceeded',
    'usage_not_included',
    'Quota exceeded for metric: generate_content_free_tier_requests, limit: 0',
    'exceeded_current_quota_error Your account is suspended',
  ])('marks money or plan that ran out for good: %j', (words) => {
    expect(signal({ words }).permanent).toBe(true);
  });

  it('says nothing of a plain per-minute throttle', () => {
    expect(signal({ words: 'rate_limit_exceeded Too many requests' })).toEqual({ quota: false, permanent: false });
  });
});
