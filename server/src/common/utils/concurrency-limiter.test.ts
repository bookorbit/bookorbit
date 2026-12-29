import { ConcurrencyLimiter } from './concurrency-limiter';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

describe('ConcurrencyLimiter', () => {
  it('runs at most the limit at once and starts the rest in arrival order', async () => {
    const limiter = new ConcurrencyLimiter(2);
    const gates = [deferred<string>(), deferred<string>(), deferred<string>(), deferred<string>()];
    const started: number[] = [];
    const results = gates.map((gate, index) =>
      limiter.run(() => {
        started.push(index);
        return gate.promise;
      }),
    );

    await tick();
    expect(started).toEqual([0, 1]);

    gates[1]!.resolve('b');
    await tick();
    expect(started).toEqual([0, 1, 2]);

    gates[0]!.resolve('a');
    await tick();
    expect(started).toEqual([0, 1, 2, 3]);

    gates[2]!.resolve('c');
    gates[3]!.resolve('d');
    expect(await Promise.all(results)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('frees the slot when a task fails', async () => {
    const limiter = new ConcurrencyLimiter(1);
    const failing = limiter.run(() => Promise.reject(new Error('boom')));
    const next = limiter.run(() => Promise.resolve('ok'));

    await expect(failing).rejects.toThrow('boom');
    expect(await next).toBe('ok');
  });

  it('treats a limit below one as one', async () => {
    const limiter = new ConcurrencyLimiter(0);
    const gate = deferred<void>();
    let secondStarted = false;
    const first = limiter.run(() => gate.promise);
    const second = limiter.run(() => {
      secondStarted = true;
      return Promise.resolve();
    });

    await tick();
    expect(secondStarted).toBe(false);
    gate.resolve();
    await Promise.all([first, second]);
    expect(secondStarted).toBe(true);
  });

  it('drops a waiting task whose signal aborts and gives its turn to the next one', async () => {
    const limiter = new ConcurrencyLimiter(1);
    const gate = deferred<void>();
    const running = limiter.run(() => gate.promise);
    const controller = new AbortController();
    const abandonedTask = vi.fn(() => Promise.resolve('abandoned'));
    const abandoned = limiter.run(abandonedTask, controller.signal);
    const next = limiter.run(() => Promise.resolve('next'));

    controller.abort(new Error('gone'));
    await expect(abandoned).rejects.toThrow('gone');

    gate.resolve();
    await running;
    expect(await next).toBe('next');
    expect(abandonedTask).not.toHaveBeenCalled();
  });

  it('refuses a task whose signal has already aborted without using a slot', async () => {
    const limiter = new ConcurrencyLimiter(1);
    await expect(limiter.run(() => Promise.resolve('late'), AbortSignal.abort(new Error('gone')))).rejects.toThrow('gone');
    expect(await limiter.run(() => Promise.resolve('ok'))).toBe('ok');
  });

  it('lets a started task finish when its signal aborts, and frees the slot once', async () => {
    const limiter = new ConcurrencyLimiter(1);
    const controller = new AbortController();
    const gate = deferred<string>();
    const queuedFirst = limiter.run(() => gate.promise);
    const started = limiter.run(() => Promise.resolve('finished'), controller.signal);
    gate.resolve('first');
    await queuedFirst;
    expect(await started).toBe('finished');
    controller.abort(new Error('gone'));

    const order: number[] = [];
    const last = deferred<void>();
    const a = limiter.run(() => {
      order.push(1);
      return last.promise;
    });
    const b = limiter.run(() => {
      order.push(2);
      return Promise.resolve();
    });
    await tick();
    expect(order).toEqual([1]);
    last.resolve();
    await Promise.all([a, b]);
    expect(order).toEqual([1, 2]);
  });
});
