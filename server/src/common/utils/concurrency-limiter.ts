/**
 * Runs at most `limit` tasks at once across every caller that shares it; the rest wait their turn in
 * arrival order. For work that arrives in bursts from separate requests, where a per-call
 * {@link mapWithConcurrency} cannot see the other callers.
 */
export class ConcurrencyLimiter {
  private active = 0;
  private readonly waiting: Array<() => void> = [];
  private readonly limit: number;

  constructor(limit: number) {
    this.limit = Math.max(1, Math.floor(limit));
  }

  async run<T>(task: () => Promise<T>): Promise<T> {
    await this.acquire();
    try {
      return await task();
    } finally {
      this.release();
    }
  }

  private acquire(): Promise<void> {
    if (this.active < this.limit) {
      this.active += 1;
      return Promise.resolve();
    }
    return new Promise((resolve) => this.waiting.push(resolve));
  }

  private release(): void {
    const next = this.waiting.shift();
    // The slot passes straight to the next task, so `active` stays as it is.
    if (next) next();
    else this.active -= 1;
  }
}
