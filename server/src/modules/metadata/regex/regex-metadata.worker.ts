import { parentPort, workerData } from 'node:worker_threads';
import {
  evaluateRegexMetadata,
  type RegexMetadataTask,
  type RegexMetadataWorkerData,
  type RegexMetadataWorkerMessage,
} from './regex-metadata-engine';

const shared = workerData as RegexMetadataWorkerData;

function reply(result: RegexMetadataWorkerMessage['result']): void {
  // The last reply supplies the next task's CPU baseline without an extra message on every match.
  const cpuUsage = process.platform === 'sunos' ? undefined : process.threadCpuUsage();
  parentPort!.postMessage({ result, cpuUsage } satisfies RegexMetadataWorkerMessage);
}

parentPort!.on('message', (task: RegexMetadataTask) => reply(evaluateRegexMetadata(task, shared)));
reply('ready');
