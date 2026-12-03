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

/** Starts a worker beside this module's caller: `name` in `dir`, built or, in development, as source. */
export function startTextWorker(dir: string, name: string, data: unknown): TextWorkerProcess {
  const built = join(dir, `${name}.js`);
  const source = join(dir, `${name}.ts`);
  const path = !existsSync(built) && existsSync(source) ? source : built;
  return new Worker(path, {
    workerData: data,
    execArgv: path.endsWith('.ts') ? ['--import', 'tsx'] : undefined,
    resourceLimits: { maxOldGenerationSizeMb: WORKER_HEAP_MB },
  });
}

/** Waits for a worker's one answer. Rejects with `BookTextError` when it fails, dies or takes too long. */
export function textWorkerAnswer<T>(worker: TextWorkerProcess, timeoutMs = BOOK_TEXT_TIMEOUT_MS): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const settle = (callback: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      callback();
    };
    const timer = setTimeout(() => {
      settle(() => reject(new BookTextError('unreadable', 'reading the book timed out')));
      void worker.terminate();
    }, timeoutMs);
    timer.unref?.();

    worker.once('message', (message) => {
      settle(() => {
        const typed = message as TextWorkerMessage<T> | null;
        if (typed?.type === 'result') resolve(typed.result);
        else if (typed?.type === 'error') reject(new BookTextError(typed.reason ?? 'unreadable', typed.errorMessage));
        else reject(new BookTextError('unreadable', 'the text worker answered nothing usable'));
      });
    });
    worker.once('error', (error) => settle(() => reject(new BookTextError('unreadable', error.message))));
    worker.once('exit', (code) => settle(() => reject(new BookTextError('unreadable', `the text worker exited with code ${code}`))));
  });
}
