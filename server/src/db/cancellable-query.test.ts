import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';

import { runCancellable } from './cancellable-query';

type Db = Parameters<typeof runCancellable>[0];

const PID = 4242;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

function makeDb() {
  const log: string[] = [];
  const cancelAnswer = deferred<unknown>();
  const tx = { execute: vi.fn().mockResolvedValue({ rows: [{ pid: PID }] }) };
  const db = {
    execute: vi.fn((query: SQL) => {
      const { sql, params } = new PgDialect().sqlToQuery(query);
      log.push(`${sql} ${JSON.stringify(params)}`);
      return cancelAnswer.promise;
    }),
    transaction: vi.fn(async (run: (executor: unknown) => Promise<unknown>) => {
      try {
        return await run(tx);
      } finally {
        log.push('connection released');
      }
    }),
  };
  return { db: db as unknown as Db, mocks: db, tx, log, cancelAnswer };
}

describe('runCancellable', () => {
  const gone = new Error('gone');

  it('reads straight from the pool when nothing can abort it', async () => {
    const { db, mocks } = makeDb();
    const read = vi.fn().mockResolvedValue('rows');

    await expect(runCancellable(db, undefined, read)).resolves.toBe('rows');

    expect(read).toHaveBeenCalledWith(db);
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it('returns the rows and cancels nothing when the signal stays quiet', async () => {
    const { db, mocks, tx } = makeDb();
    const controller = new AbortController();
    const read = vi.fn().mockResolvedValue('rows');

    await expect(runCancellable(db, controller.signal, read)).resolves.toBe('rows');
    controller.abort(gone);

    expect(read).toHaveBeenCalledWith(tx);
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it('cancels the running read by its own backend and rejects with the reason', async () => {
    const { db, log, cancelAnswer } = makeDb();
    const controller = new AbortController();
    const running = deferred<string>();
    const outcome = expect(runCancellable(db, controller.signal, () => running.promise)).rejects.toBe(gone);
    await settle();

    controller.abort(gone);
    cancelAnswer.resolve(undefined);
    running.reject(new Error('canceling statement due to user request'));

    await outcome;
    expect(log).toEqual([`SELECT pg_cancel_backend($1) [${PID}]`, 'connection released']);
  });

  it('keeps the connection until a cancel that came too late has been answered', async () => {
    const { db, log, cancelAnswer } = makeDb();
    const controller = new AbortController();
    const running = deferred<string>();
    const outcome = expect(runCancellable(db, controller.signal, () => running.promise)).rejects.toBe(gone);
    await settle();

    controller.abort(gone);
    running.resolve('rows');
    await settle();
    expect(log).not.toContain('connection released');

    cancelAnswer.resolve(undefined);
    await outcome;
    expect(log.at(-1)).toBe('connection released');
  });

  it('lets the read end by itself when the cancel request fails', async () => {
    const { db, cancelAnswer } = makeDb();
    const controller = new AbortController();
    const running = deferred<string>();
    const outcome = expect(runCancellable(db, controller.signal, () => running.promise)).rejects.toBe(gone);
    await settle();

    controller.abort(gone);
    cancelAnswer.reject(new Error('no connection available'));
    running.resolve('rows');

    await outcome;
  });

  it('never starts a read whose signal has already aborted', async () => {
    const { db, mocks, tx } = makeDb();
    const read = vi.fn();
    await expect(runCancellable(db, AbortSignal.abort(gone), read)).rejects.toBe(gone);
    expect(mocks.transaction).not.toHaveBeenCalled();

    const controller = new AbortController();
    tx.execute.mockImplementation(() => {
      controller.abort(gone);
      return Promise.resolve({ rows: [{ pid: PID }] });
    });
    await expect(runCancellable(db, controller.signal, read)).rejects.toBe(gone);
    expect(read).not.toHaveBeenCalled();
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it('passes on a failure that has nothing to do with the signal', async () => {
    const { db } = makeDb();
    const failure = new Error('syntax error');
    await expect(runCancellable(db, new AbortController().signal, () => Promise.reject(failure))).rejects.toBe(failure);
  });
});
