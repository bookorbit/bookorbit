import { stat } from 'fs/promises';

import { computeFileHash } from './hash';

export type FileHasher = (absolutePath: string) => Promise<string>;

// The scanner's stability wait takes a file changed within the last minute to be possibly still
// arriving. Such a file is read on every call, so reuse never outlives that wait's judgement.
const SETTLED_AFTER_MS = 60_000;

/**
 * Fingerprints each file once while it stays as it was. Registering one new book used to read the
 * same file up to three times: to spot a move, to spot a transfer, and to record it.
 *
 * A repeat call answers the earlier fingerprint only for a file that had settled when it was read
 * and whose identity, size and timestamps are unchanged since. A file still being written is read
 * every time, as before, so it is never recorded with a half-copied fingerprint. A file that cannot
 * be examined is fingerprinted directly and not kept, which leaves every failure exactly where it
 * surfaced before.
 */
export function createFileHasher(): FileHasher {
  const known = new Map<string, { version: string; hash: string }>();
  return async (absolutePath) => {
    // Examined before reading: a change made while the file is being read then shows next time.
    const version = await settledVersion(absolutePath);
    const cached = known.get(absolutePath);
    if (version !== null && cached?.version === version) return cached.hash;
    const hash = await computeFileHash(absolutePath);
    if (version === null) known.delete(absolutePath);
    else known.set(absolutePath, { version, hash });
    return hash;
  };
}

/** The file's identity, size and timestamps, or null when it changed too recently or cannot be examined. */
async function settledVersion(absolutePath: string): Promise<string | null> {
  try {
    const stats = await stat(absolutePath, { bigint: true });
    if (Date.now() - stats.mtime.getTime() <= SETTLED_AFTER_MS) return null;
    return `${stats.dev}:${stats.ino}:${stats.size}:${stats.mtimeNs}:${stats.ctimeNs}`;
  } catch {
    return null;
  }
}
