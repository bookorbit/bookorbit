import { Logger } from '@nestjs/common';

import { sanitizeLogValue } from '../utils/log-sanitize.utils';

export interface StatsCacheOptions {
  ttlMs: number;
  maxEntries: number;
  /**
   * How long past its time, or past {@link StatsCache.markStale}, an entry may still answer a caller
   * that accepts a stale answer while a fresh one loads behind it. Zero, the default, never does.
   */
  staleMs?: number;
}

export interface StatsCacheGetOptions<T> {
  /**
   * Accept an entry past its time, reloaded in the background, when this says yes for its value; a
   * no waits for a fresh load like a caller that passes nothing.
   */
  serveStale?: (value: T) => boolean | Promise<boolean>;
}

interface CacheEntry {
  value: unknown;
  expiresAt: number;
  staleUntil: number;
  lastAccessedAt: number;
}

export class StatsCache {
  private readonly logger = new Logger(StatsCache.name);
  private generation = 0;
  private readonly entries = new Map<string, CacheEntry>();
  private readonly inFlight = new Map<string, Promise<unknown>>();
  private readonly scopeIndex = new Map<string, Set<string>>();
  private readonly scopeGen = new Map<string, number>();

  constructor(private readonly options: StatsCacheOptions) {}

  async get<T>(scope: string, key: string, load: () => Promise<T>, options?: StatsCacheGetOptions<T>): Promise<T> {
    const fullKey = `${scope}::${key}`;
    const now = Date.now();

    const entry = this.entries.get(fullKey);
    if (entry) {
      if (entry.expiresAt > now) {
        entry.lastAccessedAt = now;
        return entry.value as T;
      }
      if (entry.staleUntil > now && options?.serveStale) {
        const accepted = await options.serveStale(entry.value as T);
        // Reloaded or dropped while the caller decided: answer from what is there now.
        if (this.entries.get(fullKey) !== entry) return this.get(scope, key, load, options);
        if (accepted) {
          entry.lastAccessedAt = Date.now();
          this.load(scope, fullKey, load).catch((error: unknown) => this.logRefreshFailure(error));
          return entry.value as T;
        }
      }
      if (entry.staleUntil <= Date.now() && this.entries.get(fullKey) === entry) {
        this.entries.delete(fullKey);
        this.removeScopeEntry(scope, fullKey);
      }
    }

    return this.load(scope, fullKey, load);
  }

  /**
   * Every entry now answers only callers that accept a stale answer, until it is reloaded. Loads
   * already running when the data changed are not kept, as with {@link clear}.
   */
  markStale(): void {
    this.generation += 1;
    this.inFlight.clear();
    const now = Date.now();
    for (const entry of this.entries.values()) entry.expiresAt = Math.min(entry.expiresAt, now);
  }

  clearForScope(scope: string): void {
    this.scopeGen.set(scope, (this.scopeGen.get(scope) ?? 0) + 1);

    const prefix = `${scope}::`;
    for (const fullKey of this.inFlight.keys()) {
      if (fullKey.startsWith(prefix)) {
        this.inFlight.delete(fullKey);
      }
    }

    const keys = this.scopeIndex.get(scope);
    if (!keys) return;
    for (const fullKey of keys) {
      this.entries.delete(fullKey);
    }
    this.scopeIndex.delete(scope);
  }

  clearForScopePrefix(prefix: string): void {
    const scopes = new Set([...this.scopeGen.keys(), ...this.scopeIndex.keys()]);
    for (const fullKey of this.inFlight.keys()) {
      const separatorIndex = fullKey.indexOf('::');
      if (separatorIndex >= 0) scopes.add(fullKey.slice(0, separatorIndex));
    }
    for (const scope of scopes) {
      if (scope.startsWith(prefix)) this.clearForScope(scope);
    }
  }

  clear(): void {
    this.generation += 1;
    this.entries.clear();
    this.inFlight.clear();
    this.scopeIndex.clear();
    this.scopeGen.clear();
  }

  /** The load running for this entry, or a new one whose answer is kept unless the cache was cleared meanwhile. */
  private load<T>(scope: string, fullKey: string, load: () => Promise<T>): Promise<T> {
    const inFlight = this.inFlight.get(fullKey);
    if (inFlight) {
      return inFlight as Promise<T>;
    }

    const generation = this.generation;
    const gen = this.scopeGen.get(scope) ?? 0;

    const pending = load()
      .then((value) => {
        if (this.generation === generation && (this.scopeGen.get(scope) ?? 0) === gen) {
          const ts = Date.now();
          const expiresAt = ts + this.options.ttlMs;
          this.entries.set(fullKey, { value, expiresAt, staleUntil: expiresAt + (this.options.staleMs ?? 0), lastAccessedAt: ts });
          if (!this.scopeIndex.has(scope)) {
            this.scopeIndex.set(scope, new Set());
          }
          this.scopeIndex.get(scope)!.add(fullKey);
          this.evict();
        }
        return value;
      })
      .finally(() => {
        if (this.inFlight.get(fullKey) === pending) this.inFlight.delete(fullKey);
      });

    this.inFlight.set(fullKey, pending as Promise<unknown>);
    return pending;
  }

  private logRefreshFailure(error: unknown): void {
    const errorClass = error instanceof Error ? error.name : 'Error';
    const message = sanitizeLogValue(error instanceof Error ? error.message : String(error));
    this.logger.warn(`[stats_cache.refresh] [fail] errorClass=${errorClass} error="${message}" - background refresh failed, the stale answer stays`);
  }

  private removeScopeEntry(scope: string, fullKey: string): void {
    const scopeSet = this.scopeIndex.get(scope);
    if (!scopeSet) return;
    scopeSet.delete(fullKey);
    if (scopeSet.size === 0) {
      this.scopeIndex.delete(scope);
    }
  }

  private evict(): void {
    const now = Date.now();

    for (const [fullKey, entry] of this.entries) {
      if (entry.staleUntil <= now) {
        const scope = fullKey.split('::')[0];
        this.entries.delete(fullKey);
        this.removeScopeEntry(scope, fullKey);
      }
    }

    while (this.entries.size > this.options.maxEntries) {
      let lruKey: string | undefined;
      let lruTime = Infinity;
      for (const [fullKey, entry] of this.entries) {
        if (entry.lastAccessedAt < lruTime) {
          lruTime = entry.lastAccessedAt;
          lruKey = fullKey;
        }
      }
      if (!lruKey) break;
      const scope = lruKey.split('::')[0];
      this.entries.delete(lruKey);
      this.removeScopeEntry(scope, lruKey);
    }
  }
}
