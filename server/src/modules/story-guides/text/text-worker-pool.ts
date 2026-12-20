import { BookTextError } from './book-text.types';
import { BookTextTimeout, textWorkerAnswer, type ServingTextWorker } from './text-worker';

/** A worker is replaced after this many tasks, so nothing a book leaves behind stays for long. */
export const TASKS_PER_WORKER = 25;
/** Workers kept waiting for the next task, and for how long: each holds some hundred megabytes. */
export const RESTING_MAX = 2;
export const RESTING_MS = 30_000;

interface Slot {
  worker: ServingTextWorker;
  done: number;
  gone: boolean;
  timer: NodeJS.Timeout | null;
}

/**
 * Text workers that take one task after another, so a run of books loads and warms the reader once.
 * A task never waits for a busy worker: another one is started. A worker that failed a task is stopped.
 */
export class TextWorkerPool<D, T> {
  private readonly resting: Slot[] = [];

  constructor(private readonly create: () => ServingTextWorker) {}

  /** Rejects with `BookTextError`, as a worker of its own would. */
  async answer(task: D, timeoutMs?: number): Promise<T> {
    const slot = this.take();
    const used = slot.done > 0;
    try {
      return await this.ask(slot, task, timeoutMs);
    } catch (error) {
      // An earlier book may be what went wrong, so a failure counts only when a fresh worker has it too.
      if (!used || !mayBeLeftOver(error)) throw error;
      return await this.ask(this.start(), task, timeoutMs);
    }
  }

  private async ask(slot: Slot, task: D, timeoutMs: number | undefined): Promise<T> {
    const answer = textWorkerAnswer<T>(slot.worker, timeoutMs, slot.worker);
    answer.catch(() => undefined);
    try {
      slot.worker.postMessage(task);
      const result = await answer;
      this.rest(slot);
      return result;
    } catch (error) {
      this.stop(slot);
      throw error;
    }
  }

  private take(): Slot {
    const slot = this.resting.pop();
    if (!slot) return this.start();
    if (slot.timer) clearTimeout(slot.timer);
    slot.worker.ref();
    return slot;
  }

  private start(): Slot {
    const slot: Slot = { worker: this.create(), done: 0, gone: false, timer: null };
    slot.worker.on('error', () => this.forget(slot));
    slot.worker.on('exit', () => this.forget(slot));
    return slot;
  }

  private rest(slot: Slot): void {
    slot.done++;
    if (slot.gone) return;
    if (slot.done >= TASKS_PER_WORKER || this.resting.length >= RESTING_MAX) return this.stop(slot);
    slot.worker.unref();
    slot.timer = setTimeout(() => this.stop(slot), RESTING_MS);
    slot.timer.unref?.();
    this.resting.push(slot);
  }

  private forget(slot: Slot): void {
    slot.gone = true;
    if (slot.timer) clearTimeout(slot.timer);
    const at = this.resting.indexOf(slot);
    if (at >= 0) this.resting.splice(at, 1);
  }

  private stop(slot: Slot): void {
    this.forget(slot);
    void slot.worker.terminate();
  }
}

/** A book past the limits is past them anywhere, and one that took all its time is not given it twice. */
function mayBeLeftOver(error: unknown): boolean {
  return error instanceof BookTextError && !(error instanceof BookTextTimeout) && error.reason !== 'too-large';
}
