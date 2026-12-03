import { parentPort, workerData } from 'worker_threads';

import { BookTextError } from './book-text.types';
import type { TextWorkerMessage } from './text-worker';

/** Runs a text worker's one task and posts its answer, as `textWorkerAnswer` reads it. */
export async function answerTextWorker<D, T>(task: (data: D) => Promise<T>): Promise<void> {
  await post(task, workerData as D);
}

/** Runs the task for every message a `TextWorkerPool` sends, one at a time, and answers each. */
export function serveTextWorker<D, T>(task: (data: D) => Promise<T>): void {
  parentPort?.on('message', (data: D) => void post(task, data));
}

async function post<D, T>(task: (data: D) => Promise<T>, data: D): Promise<void> {
  let message: TextWorkerMessage<T>;
  try {
    message = { type: 'result', result: await task(data) };
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    const reason = error instanceof BookTextError ? { reason: error.reason } : {};
    message = { type: 'error', errorClass: err.name, errorMessage: err.message, ...reason };
  }
  parentPort?.postMessage(message);
}
