import { createHash } from 'node:crypto';
import { posix } from 'node:path';

import type { ChapterDocument } from './position-converter.core';

const textHashes = new WeakMap<ChapterDocument, string>();

/** Identifies a chapter by the text a reader sees, so the same chapter is recognised whatever its markup or file. */
export function chapterTextHash(doc: ChapterDocument): string {
  let hash = textHashes.get(doc);
  if (hash === undefined) {
    hash = createHash('sha256').update(doc.index.collapsed).digest('hex').slice(0, 32);
    textHashes.set(doc, hash);
  }
  return hash;
}

type Names = { byPath: Map<string, number>; byFile: Map<string, number | null> };
const spineNames = new WeakMap<readonly string[], Names>();

function decoded(href: string): string {
  try {
    return decodeURIComponent(href);
  } catch {
    return href;
  }
}

/**
 * Which spine item of another copy of the book has this item's name: its full path, or its file name
 * when only one item has it. Copies of one book can differ in how many pages come before a chapter,
 * since a read-along may gain a page for narration its text has no place for, so an index alone can
 * name the chapter before or after.
 */
export function namesakeIndex(hrefs: readonly string[], href: string): number | null {
  let names = spineNames.get(hrefs);
  if (!names) {
    names = { byPath: new Map(), byFile: new Map() };
    for (const [index, path] of hrefs.map(decoded).entries()) {
      if (!names.byPath.has(path)) names.byPath.set(path, index);
      const file = posix.basename(path);
      names.byFile.set(file, names.byFile.has(file) ? null : index);
    }
    spineNames.set(hrefs, names);
  }
  const wanted = decoded(href);
  return names.byPath.get(wanted) ?? names.byFile.get(posix.basename(wanted)) ?? null;
}
