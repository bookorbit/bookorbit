import { foldText } from '../print/fold';
import { sketchOf } from '../print/hashes';
import type { BookTextWorkerData } from './book-text-reader';
import type { BookText } from './book-text.types';
import { extractBookText } from './foliate-book-text';
import { answerTextWorker } from './text-worker-thread';

void answerTextWorker<BookTextWorkerData, BookText>(async (data) => {
  const book = await extractBookText(data.absolutePath, data.foliateDir, data.limits);
  return data.sketch ? { ...book, sketch: sketchOf(foldText(book.sections, []).letters) } : book;
});
