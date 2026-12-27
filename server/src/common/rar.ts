import { createExtractorFromFile, type ExtractorFromFileOptions } from 'node-unrar-js';

export type RarExtractor = Awaited<ReturnType<typeof createExtractorFromFile>>;

let lastRun: Promise<void> = Promise.resolve();

/**
 * Opens a RAR from disk and hands it to `use`, one archive at a time for the whole server.
 *
 * node-unrar-js sends every file read and write to whichever extractor was created last, so two
 * callers that overlap can extract into each other's folder. `use` must do all of its work
 * synchronously: the next archive is opened as soon as it returns.
 */
export function withRarExtractor<T>(options: ExtractorFromFileOptions, use: (extractor: RarExtractor) => T): Promise<T> {
  const run = lastRun.then(async () => use(await createExtractorFromFile(options)));
  const settled = (): void => undefined;
  lastRun = run.then(settled, settled);
  return run;
}
