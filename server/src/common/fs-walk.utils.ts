import { readdir } from 'fs/promises';
import { isAbsolute, join, relative, sep } from 'path';

/**
 * Generic recursive directory traversal behind the book scanner.
 *
 * Only the traversal itself lives here: callers receive the entries through `visit` and do their own
 * grouping. The behaviour lives here - dotfile and symlink skips, the path-length ceiling, tolerating
 * an unreadable directory instead of failing the whole walk, and bounding how many directories are
 * read at once so a deep tree cannot exhaust the file descriptor table.
 */

export const WALK_MAX_PATH_LENGTH = 4096;
export const WALK_DIR_CONCURRENCY_LIMIT = 50;

const PERMISSION_ERROR_CODES = new Set(['EACCES', 'EPERM']);
// Network shares can list an entry in its parent that then fails to open (a stale SMB entry gives
// ENOENT, a stale NFS handle ESTALE), so a subdirectory that vanished or cannot be read is skipped
// rather than failing the whole walk.
const UNREADABLE_SUBDIRECTORY_ERROR_CODES = new Set(['ENOENT', 'ENOTDIR', 'EIO', 'ELOOP', 'ESTALE']);

export interface WalkedDirectory {
  /** Absolute path of the directory being visited. */
  path: string;
  /** Absolute paths of its regular, non-symlink, non-excluded files. */
  filePaths: string[];
  /** Absolute paths of the subdirectories the walk is about to descend into. */
  subdirectoryPaths: string[];
}

export type WalkSkippedEntryReason = 'symlink' | 'path_too_long';

export interface WalkDirectoryTreeOptions {
  /** Called for every readable directory, parents before children. */
  visit: (directory: WalkedDirectory) => Promise<void> | void;
  excludePath?: PathExcludeMatcher;
  /** Absolute directory paths the walk neither visits nor descends into, the root included. */
  skipDirectories?: ReadonlySet<string>;
  logger?: (message: string) => void;
  /** Entries the walk refused to hand to `visit`, for callers that have to account for them. */
  onSkippedEntry?: (entry: { path: string; reason: WalkSkippedEntryReason }) => void;
  maxPathLength?: number;
  concurrencyLimit?: number;
}

export interface WalkDirectoryTreeResult {
  /** Directories that could not be read: denied by permissions, or subdirectories that vanished or failed to open. */
  skippedDirs: Set<string>;
}

export type PathExcludeMatcher = (absolutePath: string) => boolean;

// Only * is special within a name. Search literal chunks in order so repeated wildcards
// cannot cause regex backtracking, and punctuation such as #, ? and [ stays literal.
function compileName(pattern: string): (name: string) => boolean {
  if (!pattern.includes('*')) return (name) => name === pattern;
  const chunks = pattern.split(/\*+/);
  const first = chunks.shift()!;
  const last = chunks.pop()!;
  return (name) => {
    if (!name.startsWith(first) || !name.endsWith(last)) return false;
    let offset = first.length;
    for (const chunk of chunks) {
      const index = name.indexOf(chunk, offset);
      if (index < 0) return false;
      offset = index + chunk.length;
    }
    return offset <= name.length - last.length;
  };
}

function compilePath(pattern: string): (segments: string[]) => boolean {
  const parts = pattern.split('/').map((part) => (part === '**' ? null : compileName(part)));
  return (segments) => {
    let part = 0;
    let segment = 0;
    let globstar = -1;
    let retry = 0;
    // An exhausted pattern excludes every descendant. Try ** as zero segments first,
    // then let the most recent ** absorb one more segment on a mismatch.
    while (part < parts.length) {
      const matches = parts[part];
      if (matches === null) {
        globstar = part++;
        retry = segment;
      } else if (segment === segments.length) {
        return false;
      } else if (matches(segments[segment])) {
        part++;
        segment++;
      } else if (globstar >= 0) {
        part = globstar + 1;
        segment = ++retry;
      } else {
        return false;
      }
    }
    return true;
  };
}

/** Bare names match at any depth. Slash patterns start at the configured library folder, even for a targeted scan. */
export function buildPathExcludeMatcher(root: string, patterns: readonly string[], skipHidden = false): PathExcludeMatcher {
  if (!skipHidden && patterns.length === 0) return () => false;
  const names = patterns.filter((pattern) => !pattern.includes('/')).map(compileName);
  const paths = patterns.filter((pattern) => pattern.includes('/')).map(compilePath);
  return (absolutePath) => {
    const path = relative(root, absolutePath);
    if (!path || path === '..' || path.startsWith('..' + sep) || isAbsolute(path)) return false;
    const segments = path.split(sep);
    if (skipHidden && segments.some((segment) => segment.startsWith('.'))) return true;
    return names.some((matches) => segments.some(matches)) || paths.some((matches) => matches(segments));
  };
}

export async function walkDirectoryTree(root: string, options: WalkDirectoryTreeOptions): Promise<WalkDirectoryTreeResult> {
  const skippedDirs = new Set<string>();
  if (options.skipDirectories?.has(root) || options.excludePath?.(root)) return { skippedDirs };
  await collectDirectory(root, options, skippedDirs, true);
  return { skippedDirs };
}

async function collectDirectory(dir: string, options: WalkDirectoryTreeOptions, skippedDirs: Set<string>, isRoot = false): Promise<void> {
  const maxPathLength = options.maxPathLength ?? WALK_MAX_PATH_LENGTH;
  const concurrencyLimit = options.concurrencyLimit ?? WALK_DIR_CONCURRENCY_LIMIT;

  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code && PERMISSION_ERROR_CODES.has(code)) {
      options.logger?.(`Permission denied reading folder, skipping: ${dir}`);
      skippedDirs.add(dir);
      return;
    }
    // A missing root means the library itself is gone or unmounted, which must not read as an empty library.
    if (!isRoot && code && UNREADABLE_SUBDIRECTORY_ERROR_CODES.has(code)) {
      options.logger?.(`Cannot read folder (${code}), skipping: ${dir}`);
      skippedDirs.add(dir);
      return;
    }
    throw err;
  }

  const subdirectoryPaths: string[] = [];
  const filePaths: string[] = [];

  for (const entry of entries) {
    const full = join(dir, entry.name);

    if (entry.name.startsWith('.')) continue;
    if (options.excludePath?.(full)) continue;

    if (entry.isSymbolicLink()) {
      options.onSkippedEntry?.({ path: full, reason: 'symlink' });
      continue;
    }
    if (entry.isDirectory()) {
      if (options.skipDirectories?.has(full)) continue;
      subdirectoryPaths.push(full);
    } else if (entry.isFile()) {
      if (full.length > maxPathLength) {
        options.logger?.(`Path exceeds ${maxPathLength} characters, skipping: ${full}`);
        options.onSkippedEntry?.({ path: full, reason: 'path_too_long' });
        continue;
      }
      filePaths.push(full);
    }
  }

  // Parents are visited before children so a caller can carry state down the tree.
  await options.visit({ path: dir, filePaths, subdirectoryPaths });

  for (let index = 0; index < subdirectoryPaths.length; index += concurrencyLimit) {
    const chunk = subdirectoryPaths.slice(index, index + concurrencyLimit);
    await Promise.all(chunk.map((full) => collectDirectory(full, options, skippedDirs)));
  }
}
