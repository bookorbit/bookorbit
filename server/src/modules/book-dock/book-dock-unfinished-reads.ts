import type { BookDockFileRow } from '../../db/schema';

/**
 * How often a file may be started on without being read to the end. Once could be an ordinary
 * restart that happened to land in the middle; this many in a row means the file is what stops the
 * server, and reading it again would only stop it again.
 */
export const MAX_UNFINISHED_READS = 3;

/** Only a file that was given up on keeps its count: one that was read, well or badly, clears it. */
export function keepsStoppingServer(row: Pick<BookDockFileRow, 'unfinishedReads'>): boolean {
  return row.unfinishedReads >= MAX_UNFINISHED_READS;
}
