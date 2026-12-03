import { parentPort, workerData } from 'worker_threads';

import { BookTextError } from './book-text.types';
import type { TextWorkerMessage } from './text-worker';

/** Runs a text worker's one task and posts its answer, as `textWorkerAnswer` reads it. */
export async function answerTextWorker<D, T>(task: (data: D) => Promise<T>): Promise<void> {
  let message: TextWorkerMessage<T>;
  try {
    message = { type: 'result', result: await task(workerData as D) };
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    const reason = error instanceof BookTextError ? { reason: error.reason } : {};
    message = { type: 'error', errorClass: err.name, errorMessage: err.message, ...reason };
  }
  parentPort?.postMessage(message);
}
