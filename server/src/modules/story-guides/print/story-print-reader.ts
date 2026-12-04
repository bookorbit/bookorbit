import { textWorkerFile, type ReadBookTextOptions } from '../text/book-text-reader';
import { startTextWorker } from '../text/text-worker';
import { TextWorkerPool } from '../text/text-worker-pool';
import type { StoryPrintAnswer, StoryPrintRequest, StoryPrintWorkerData } from './story-print-tasks';

export type { PackedPrint, PackedSource, StoryPrintAnswer, StoryPrintRequest } from './story-print-tasks';

export interface ReadStoryPrintOptions extends Pick<ReadBookTextOptions, 'foliateDir' | 'timeoutMs' | 'limits'> {
  workers?: TextWorkerPool<StoryPrintWorkerData, StoryPrintAnswer>;
}

const shared = new TextWorkerPool<StoryPrintWorkerData, StoryPrintAnswer>(() => startTextWorker(__dirname, 'story-print.worker'));

/**
 * Reads a book in a worker thread and makes its print, or matches and places guides in it, there:
 * hashing a long book would hold up every other request. Throws `BookTextError` as `readBookText` does.
 */
export async function readStoryPrint(
  absolutePath: string,
  request: StoryPrintRequest,
  options: ReadStoryPrintOptions = {},
): Promise<StoryPrintAnswer> {
  const file = await textWorkerFile(absolutePath, options);
  return await (options.workers ?? shared).answer({ ...file, request }, options.timeoutMs);
}
