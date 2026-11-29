import { Injectable } from '@nestjs/common';

export const KOREADER_AUTH_FAILURE_WINDOW_MS = 60_000;
export const KOREADER_AUTH_MAX_PAIR_FAILURES = 5;
export const KOREADER_AUTH_MAX_IP_FAILURES = 20;
export const KOREADER_AUTH_MAX_TRACKED_KEYS = 10_000;

const MAX_KEY_PART_LENGTH = 128;

interface FailureWindow {
  startedAt: number;
  failures: number;
}

/**
 * Counts failed KOReader authentication attempts per `(clientIp, username)` pair and per client IP.
 * `@nestjs/throttler` is not used here because legitimate KOReader plugin traffic sends bursts of
 * authenticated requests (catalog thumbnails, sync sweeps), and successful requests must not count.
 */
@Injectable()
export class KoreaderAuthFailureLimiter {
  private readonly pairWindows = new Map<string, FailureWindow>();
  private readonly ipWindows = new Map<string, FailureWindow>();

  blockedRetryAfterSeconds(address: string | null, username: string): number | null {
    const now = Date.now();
    const ipKey = this.normalizeIp(address);
    const pairKey = this.buildPairKey(ipKey, username);

    const pairWindow = this.currentWindow(this.pairWindows, pairKey, now);
    const ipWindow = this.currentWindow(this.ipWindows, ipKey, now);

    const pairRetry = pairWindow && pairWindow.failures >= KOREADER_AUTH_MAX_PAIR_FAILURES ? this.retryAfterSeconds(pairWindow, now) : null;
    const ipRetry = ipWindow && ipWindow.failures >= KOREADER_AUTH_MAX_IP_FAILURES ? this.retryAfterSeconds(ipWindow, now) : null;

    if (pairRetry === null && ipRetry === null) return null;
    return Math.max(pairRetry ?? 0, ipRetry ?? 0);
  }

  recordFailure(address: string | null, username: string): void {
    const now = Date.now();
    const ipKey = this.normalizeIp(address);
    const pairKey = this.buildPairKey(ipKey, username);

    this.incrementWindow(this.pairWindows, pairKey, now);
    this.incrementWindow(this.ipWindows, ipKey, now);
  }

  clearSuccess(address: string | null, username: string): void {
    const ipKey = this.normalizeIp(address);
    // Clear only the pair bucket so one valid credential cannot reset the per-IP spray cap.
    this.pairWindows.delete(this.buildPairKey(ipKey, username));
  }

  private normalizeIp(address: string | null): string {
    const trimmed = address?.trim();
    return trimmed ? trimmed.slice(0, MAX_KEY_PART_LENGTH) : 'unknown';
  }

  private buildPairKey(ipKey: string, username: string): string {
    const normalizedUser = username.trim().toLowerCase().slice(0, MAX_KEY_PART_LENGTH);
    return `${ipKey}\0${normalizedUser}`;
  }

  private currentWindow(map: Map<string, FailureWindow>, key: string, now: number): FailureWindow | null {
    const window = map.get(key);
    if (!window) return null;
    if (now - window.startedAt >= KOREADER_AUTH_FAILURE_WINDOW_MS) {
      map.delete(key);
      return null;
    }
    return window;
  }

  private incrementWindow(map: Map<string, FailureWindow>, key: string, now: number): void {
    const existing = this.currentWindow(map, key, now);
    if (existing) {
      existing.failures += 1;
      return;
    }

    // Map insertion order matches ascending startedAt, so the head is always expired or oldest.
    if (map.size >= KOREADER_AUTH_MAX_TRACKED_KEYS) {
      const oldest = map.keys().next().value;
      if (oldest !== undefined) map.delete(oldest);
    }

    map.set(key, { startedAt: now, failures: 1 });
  }

  private retryAfterSeconds(window: FailureWindow, now: number): number {
    return Math.max(1, Math.ceil((window.startedAt + KOREADER_AUTH_FAILURE_WINDOW_MS - now) / 1000));
  }
}
