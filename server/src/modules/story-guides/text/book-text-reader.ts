import { stat } from 'fs/promises';

import { BOOK_TEXT_LIMITS, type BookTextLimits } from './book-text-limits';
import { BookTextError, type BookText } from './book-text.types';
import { FOLIATE_DIR } from './foliate-book-text';
import { startTextWorker, textWorkerAnswer, type TextWorkerProcess } from './text-worker';

/** The file a text worker opens, and how. */
export interface TextWorkerFile {
  absolutePath: string;
  foliateDir: string;
  limits: BookTextLimits;
}

export interface BookTextWorkerData extends TextWorkerFile {
  /** Also make the text's sketch. */
  sketch: boolean;
}

export type BookTextWorkerFactory = (data: BookTextWorkerData) => TextWorkerProcess;

export interface ReadBookTextOptions {
  foliateDir?: string;
  timeoutMs?: number;
  limits?: Partial<BookTextLimits>;
  sketch?: boolean;
  createWorker?: BookTextWorkerFactory;
}

export function createBookTextWorker(data: BookTextWorkerData): TextWorkerProcess {
  return startTextWorker(__dirname, 'book-text.worker', data);
}

/** The file for a text worker. Throws `BookTextError` when there is none. */
export async function textWorkerFile(
  absolutePath: string,
  options: { foliateDir?: string; limits?: Partial<BookTextLimits> } = {},
): Promise<TextWorkerFile> {
  const info = await stat(absolutePath).catch(() => null);
  if (!info?.isFile()) throw new BookTextError('unreadable', 'file is missing');
  return { absolutePath, foliateDir: options.foliateDir ?? FOLIATE_DIR, limits: { ...BOOK_TEXT_LIMITS, ...options.limits } };
}

/**
 * Reads a book's sections in a worker thread, so a large or hostile file cannot stall or exhaust
 * the server's own event loop and heap. Throws `BookTextError` with `too-large` for a book past the
 * text limits, which the worker checks before parsing any section, and `unreadable` for anything
 * foliate cannot open in time.
 */
export async function readBookText(absolutePath: string, options: ReadBookTextOptions = {}): Promise<BookText> {
  const file = await textWorkerFile(absolutePath, options);
  const worker = (options.createWorker ?? createBookTextWorker)({ ...file, sketch: options.sketch ?? false });
  return await textWorkerAnswer<BookText>(worker, options.timeoutMs);
}
