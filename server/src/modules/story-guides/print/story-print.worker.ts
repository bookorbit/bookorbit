import { answerTextWorker } from '../text/text-worker-thread';
import { extractBookText } from '../text/foliate-book-text';
import { answerStoryPrint, type StoryPrintAnswer, type StoryPrintWorkerData } from './story-print-tasks';

void answerTextWorker<StoryPrintWorkerData, StoryPrintAnswer>(async (data) =>
  answerStoryPrint(await extractBookText(data.absolutePath, data.foliateDir, data.limits), data),
);
