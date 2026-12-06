import { existsSync } from 'fs';
import { join } from 'path';
import { Worker } from 'worker_threads';

import { BookTextError, type BookTextFailure } from './book-text.types';

/** A book a worker cannot finish in this time counts as unreadable. */
export const BOOK_TEXT_TIMEOUT_MS = 5 * 60 * 1000;
const WORKER_HEAP_MB = 1536;

export type TextWorkerMessage<T> =
  { type: 'result'; result: T } | { type: 'error'; errorClass: string; errorMessage: string; reason?: BookTextFailure };

export interface TextWorkerProcess {
  once(event: 'message', listener: (message: unknown) => void): this;
  once(event: 'error', listener: (error: Error) => void): this;
  once(event: 'exit', listener: (code: number) => void): this;
  terminate(): Promise<number>;
}

/** A worker that takes one task after another. */
export interface ServingTextWorker extends TextWorkerProcess {
  on(event: 'error', listener: (error: Error) => void): this;
  on(event: 'exit', listener: (code: number) => void): this;
  off(event: 'message', listener: (message: unknown) => void): this;
  off(event: 'error', listener: (error: Error) => void): this;
  off(event: 'exit', listener: (code: number) => void): this;
  postMessage(task: unknown): void;
  ref(): void;
  unref(): void;
}

export class BookTextTimeout extends BookTextError {
  constructor() {
    super('unreadable', 'reading the book timed out');
  }
}

/** Starts a worker beside this module's caller: `name` in `dir`, built or, in development, as source. */
export function startTextWorker(dir: string, name: string, data?: unknown): Worker {
  const built = join(dir, `${name}.js`);
  const source = join(dir, `${name}.ts`);
  const path = !existsSync(built) && existsSync(source) ? source : built;
  return new Worker(path, {
    workerData: data,
    execArgv: path.endsWith('.ts') ? ['--import', 'tsx'] : undefined,
    resourceLimits: { maxOldGenerationSizeMb: WORKER_HEAP_MB },
  });
}

/**
 * Waits for a worker's answer to one task. Rejects with `BookTextError` when it fails, dies or takes
 * too long. `goingOn` is a worker that lives past this task, so what was listened for is taken off it
 * again; it needs a listener of its own for errors, as an unheard one would end the server.
 */
export function textWorkerAnswer<T>(worker: TextWorkerProcess, timeoutMs = BOOK_TEXT_TIMEOUT_MS, goingOn?: ServingTextWorker): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const settle = (callback: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      goingOn?.off('message', onMessage);
      goingOn?.off('error', onError);
      goingOn?.off('exit', onExit);
      callback();
    };
    const onMessage = (message: unknown) =>
      settle(() => {
        const typed = message as TextWorkerMessage<T> | null;
        if (typed?.type === 'result') resolve(typed.result);
        else if (typed?.type === 'error') reject(new BookTextError(typed.reason ?? 'unreadable', typed.errorMessage));
        else reject(new BookTextError('unreadable', 'the text worker answered nothing usable'));
      });
    const onError = (error: Error) => settle(() => reject(new BookTextError('unreadable', error.message)));
    const onExit = (code: number) => settle(() => reject(new BookTextError('unreadable', `the text worker exited with code ${code}`)));
    const timer = setTimeout(() => {
      settle(() => reject(new BookTextTimeout()));
      void worker.terminate();
    }, timeoutMs);
    timer.unref?.();

    worker.once('message', onMessage);
    worker.once('error', onError);
    worker.once('exit', onExit);
  });
}
