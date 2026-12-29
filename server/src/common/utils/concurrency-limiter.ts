interface Waiter {
  start: () => void;
}

/**
 * Runs at most `limit` tasks at once across every caller that shares it; the rest wait their turn in
 * arrival order. For work that arrives in bursts from separate requests, where a per-call
 * {@link mapWithConcurrency} cannot see the other callers.
 *
 * A task whose `signal` aborts while it waits leaves the queue and rejects with the signal's reason.
 * One that has started is the task's own to stop.
 */
export class ConcurrencyLimiter {
  private active = 0;
  private readonly waiting = new Set<Waiter>();
  private readonly limit: number;

  constructor(limit: number) {
    this.limit = Math.max(1, Math.floor(limit));
  }

  async run<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    await this.acquire(signal);
    try {
      return await task();
    } finally {
      this.release();
    }
  }

  private acquire(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    if (this.active < this.limit) {
      this.active += 1;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const abandon = () => {
        this.waiting.delete(waiter);
        reject(signal?.reason as Error);
      };
      const waiter: Waiter = {
        start: () => {
          signal?.removeEventListener('abort', abandon);
          resolve();
        },
      };
      signal?.addEventListener('abort', abandon, { once: true });
      this.waiting.add(waiter);
    });
  }

  private release(): void {
    const [next] = this.waiting;
    // The slot passes straight to the next task, so `active` stays as it is.
    if (next) {
      this.waiting.delete(next);
      next.start();
    } else this.active -= 1;
  }
}
