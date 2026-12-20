import { EventEmitter } from 'events';

import { BookTextError } from './book-text.types';
import { RESTING_MAX, RESTING_MS, TASKS_PER_WORKER, TextWorkerPool } from './text-worker-pool';

type Reply = (task: string, worker: FakeWorker) => void;

class FakeWorker extends EventEmitter {
  readonly tasks: string[] = [];
  readonly terminate = vi.fn(() => Promise.resolve(0));
  readonly ref = vi.fn();
  readonly unref = vi.fn();

  constructor(private readonly reply: Reply) {
    super();
  }

  postMessage(task: string): void {
    this.tasks.push(task);
    queueMicrotask(() => this.reply(task, this));
  }
}

const answers: Reply = (task, worker) => worker.emit('message', { type: 'result', result: `read ${task}` });
const fails =
  (reason: 'unreadable' | 'too-large'): Reply =>
  (_task, worker) =>
    worker.emit('message', { type: 'error', errorClass: 'BookTextError', errorMessage: 'no', reason });

function setup(...replies: Reply[]) {
  const workers: FakeWorker[] = [];
  const pool = new TextWorkerPool<string, string>(() => {
    const own = replies[workers.length] ?? answers;
    const worker = new FakeWorker(own);
    workers.push(worker);
    return worker as never;
  });
  return { pool, workers };
}

/** Answers its first task, and every later one as `then` says. */
const firstThen = (then: Reply): Reply => {
  let asked = 0;
  return (task, worker) => (asked++ === 0 ? answers : then)(task, worker);
};

describe('TextWorkerPool', () => {
  afterEach(() => vi.useRealTimers());

  it('gives a run of tasks to one worker and leaves nothing of a task listening to it', async () => {
    const { pool, workers } = setup();
    await expect(pool.answer('a')).resolves.toBe('read a');
    await expect(pool.answer('b')).resolves.toBe('read b');
    expect(workers).toHaveLength(1);
    expect(workers[0].tasks).toEqual(['a', 'b']);
    expect(workers[0].listenerCount('message')).toBe(0);
    expect(workers[0].listenerCount('error')).toBe(1);
    expect(workers[0].listenerCount('exit')).toBe(1);
    expect(workers[0].unref).toHaveBeenCalledTimes(2);
    expect(workers[0].ref).toHaveBeenCalledOnce();
  });

  it('never makes a task wait for a busy worker, and keeps only a few of them afterwards', async () => {
    const { pool, workers } = setup();
    await Promise.all(Array.from({ length: RESTING_MAX + 1 }, (_, index) => pool.answer(`${index}`)));
    expect(workers).toHaveLength(RESTING_MAX + 1);
    expect(workers.filter((worker) => worker.terminate.mock.calls.length > 0)).toHaveLength(1);
  });

  it('replaces a worker after a number of tasks', async () => {
    const { pool, workers } = setup();
    for (let index = 0; index <= TASKS_PER_WORKER; index++) await pool.answer(`${index}`);
    expect(workers).toHaveLength(2);
    expect(workers[0].tasks).toHaveLength(TASKS_PER_WORKER);
    expect(workers[0].terminate).toHaveBeenCalledOnce();
  });

  it('stops a worker that has waited long enough', async () => {
    vi.useFakeTimers();
    const { pool, workers } = setup();
    await pool.answer('a');
    await vi.advanceTimersByTimeAsync(RESTING_MS);
    expect(workers[0].terminate).toHaveBeenCalledOnce();
    await pool.answer('b');
    expect(workers).toHaveLength(2);
  });

  it('does not use a worker that died while waiting', async () => {
    const { pool, workers } = setup();
    await pool.answer('a');
    workers[0].emit('error', new Error('out of memory'));
    await expect(pool.answer('b')).resolves.toBe('read b');
    expect(workers).toHaveLength(2);
  });

  it.each<[string, Reply]>([
    ['answers that it cannot read the book', fails('unreadable')],
    ['dies', (_task, worker) => void worker.emit('exit', 1)],
  ])('asks a fresh worker when a used one %s', async (_name, failure) => {
    const { pool, workers } = setup(firstThen(failure));
    await pool.answer('a');
    await expect(pool.answer('b')).resolves.toBe('read b');
    expect(workers).toHaveLength(2);
    expect(workers[0].terminate).toHaveBeenCalled();
  });

  it('fails as a fresh worker fails, and stops that one', async () => {
    const { pool, workers } = setup(fails('unreadable'));
    await expect(pool.answer('a')).rejects.toMatchObject({ reason: 'unreadable', message: 'no' });
    expect(workers).toHaveLength(1);
    expect(workers[0].terminate).toHaveBeenCalledOnce();
  });

  it('does not ask again for a book past the limits', async () => {
    const { pool, workers } = setup(firstThen(fails('too-large')));
    await pool.answer('a');
    await expect(pool.answer('b')).rejects.toMatchObject({ reason: 'too-large' });
    expect(workers).toHaveLength(1);
  });

  it('does not give a book that took all its time a second go', async () => {
    const { pool, workers } = setup(firstThen(() => undefined));
    await pool.answer('a');
    await expect(pool.answer('b', 5)).rejects.toBeInstanceOf(BookTextError);
    expect(workers).toHaveLength(1);
  });

  it('stops a worker that cannot be sent its task', async () => {
    const { pool, workers } = setup();
    await pool.answer('a');
    workers[0].postMessage = () => {
      throw new Error('cannot be cloned');
    };
    await expect(pool.answer('b')).rejects.toThrow('cannot be cloned');
    expect(workers[0].terminate).toHaveBeenCalled();
  });
});
