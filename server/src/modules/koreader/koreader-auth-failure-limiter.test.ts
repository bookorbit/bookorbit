import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  KOREADER_AUTH_FAILURE_WINDOW_MS,
  KOREADER_AUTH_MAX_IP_FAILURES,
  KOREADER_AUTH_MAX_PAIR_FAILURES,
  KOREADER_AUTH_MAX_TRACKED_KEYS,
  KoreaderAuthFailureLimiter,
} from './koreader-auth-failure-limiter';

describe('KoreaderAuthFailureLimiter', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('blocks a (clientIp, username) pair after 5 failures and resets once the window expires', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-28T12:00:00.000Z'));
    const limiter = new KoreaderAuthFailureLimiter();

    for (let i = 0; i < KOREADER_AUTH_MAX_PAIR_FAILURES; i++) {
      expect(limiter.blockedRetryAfterSeconds('10.0.0.1', 'alice')).toBeNull();
      limiter.recordFailure('10.0.0.1', 'alice');
    }

    expect(limiter.blockedRetryAfterSeconds('10.0.0.1', 'alice')).toBe(60);
    // Different username from the same IP and same username from another IP remain unblocked.
    expect(limiter.blockedRetryAfterSeconds('10.0.0.1', 'bob')).toBeNull();
    expect(limiter.blockedRetryAfterSeconds('10.0.0.2', 'alice')).toBeNull();

    vi.advanceTimersByTime(25_000);
    expect(limiter.blockedRetryAfterSeconds('10.0.0.1', 'alice')).toBe(35);

    vi.advanceTimersByTime(KOREADER_AUTH_FAILURE_WINDOW_MS - 25_000);
    expect(limiter.blockedRetryAfterSeconds('10.0.0.1', 'alice')).toBeNull();
  });

  it('normalizes username case and surrounding whitespace for pair tracking', () => {
    const limiter = new KoreaderAuthFailureLimiter();

    limiter.recordFailure('10.0.0.1', 'Alice');
    limiter.recordFailure('10.0.0.1', 'ALICE');
    limiter.recordFailure('10.0.0.1', ' alice ');
    limiter.recordFailure('10.0.0.1', 'alice');
    limiter.recordFailure('10.0.0.1', 'aLiCe');

    expect(limiter.blockedRetryAfterSeconds('10.0.0.1', 'alice')).not.toBeNull();
  });

  it('clears the pair counter on success without resetting the per-IP spray limit', () => {
    const limiter = new KoreaderAuthFailureLimiter();

    for (let i = 0; i < KOREADER_AUTH_MAX_PAIR_FAILURES - 1; i++) {
      limiter.recordFailure('10.0.0.1', 'alice');
    }
    limiter.clearSuccess('10.0.0.1', 'alice');

    // Pair failures restarted at zero after success.
    for (let i = 0; i < KOREADER_AUTH_MAX_PAIR_FAILURES - 1; i++) {
      limiter.recordFailure('10.0.0.1', 'alice');
    }
    expect(limiter.blockedRetryAfterSeconds('10.0.0.1', 'alice')).toBeNull();

    // The earlier failures still counted toward the per-IP cap.
    const remainingForIp = KOREADER_AUTH_MAX_IP_FAILURES - (KOREADER_AUTH_MAX_PAIR_FAILURES - 1) * 2;
    for (let i = 0; i < remainingForIp; i++) {
      limiter.recordFailure('10.0.0.1', `spray-${i}`);
    }
    expect(limiter.blockedRetryAfterSeconds('10.0.0.1', 'bob')).not.toBeNull();
  });

  it('blocks an IP across all usernames after 20 total failures', () => {
    vi.useFakeTimers();
    const limiter = new KoreaderAuthFailureLimiter();

    for (let i = 0; i < KOREADER_AUTH_MAX_IP_FAILURES; i++) {
      limiter.recordFailure('203.0.113.9', `user-${i}`);
    }

    expect(limiter.blockedRetryAfterSeconds('203.0.113.9', 'brand-new-user')).toBe(60);
    expect(limiter.blockedRetryAfterSeconds('203.0.113.10', 'brand-new-user')).toBeNull();

    vi.advanceTimersByTime(KOREADER_AUTH_FAILURE_WINDOW_MS);
    expect(limiter.blockedRetryAfterSeconds('203.0.113.9', 'brand-new-user')).toBeNull();
  });

  it('handles null or empty addresses and bounds tracked windows', () => {
    const limiter = new KoreaderAuthFailureLimiter();

    for (let i = 0; i < KOREADER_AUTH_MAX_PAIR_FAILURES; i++) {
      limiter.recordFailure(null, 'alice');
    }
    expect(limiter.blockedRetryAfterSeconds('', 'alice')).not.toBeNull();

    for (let i = 0; i < KOREADER_AUTH_MAX_TRACKED_KEYS + 5; i++) {
      limiter.recordFailure(`10.${Math.floor(i / 250)}.${i % 250}.1`, 'alice');
    }
    // The newest tracked entry is still present and can reach the block threshold.
    const newestIp = `10.${Math.floor((KOREADER_AUTH_MAX_TRACKED_KEYS + 4) / 250)}.${(KOREADER_AUTH_MAX_TRACKED_KEYS + 4) % 250}.1`;
    for (let i = 1; i < KOREADER_AUTH_MAX_PAIR_FAILURES; i++) {
      limiter.recordFailure(newestIp, 'alice');
    }
    expect(limiter.blockedRetryAfterSeconds(newestIp, 'alice')).not.toBeNull();
  });
});
