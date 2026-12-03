import { textWorkerFile, type ReadBookTextOptions } from '../text/book-text-reader';
import { startTextWorker, textWorkerAnswer, type TextWorkerProcess } from '../text/text-worker';
import type { StoryPrintAnswer, StoryPrintRequest, StoryPrintWorkerData } from './story-print-tasks';

export type { PackedPrint, PackedSource, StoryPrintAnswer, StoryPrintRequest } from './story-print-tasks';

export interface ReadStoryPrintOptions extends Pick<ReadBookTextOptions, 'foliateDir' | 'timeoutMs' | 'limits'> {
  createWorker?: (data: StoryPrintWorkerData) => TextWorkerProcess;
}

function createStoryPrintWorker(data: StoryPrintWorkerData): TextWorkerProcess {
  return startTextWorker(__dirname, 'story-print.worker', data);
}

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
  const worker = (options.createWorker ?? createStoryPrintWorker)({ ...file, request });
  return await textWorkerAnswer<StoryPrintAnswer>(worker, options.timeoutMs);
}
