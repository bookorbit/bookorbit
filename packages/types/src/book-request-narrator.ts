import { normalizeWorkToken } from "./book-request";
import type { ReleaseCandidateItem } from "./indexer";

/** Longest narrator a request may name, matching the column it is stored in. */
export const MAX_BOOK_REQUEST_NARRATOR_LENGTH = 255;

/** A narrator as it is stored and compared: trimmed, single-spaced, and null when nobody is named. */
export function toRequestNarrator(value: string | null | undefined): string | null {
  return value?.trim().replace(/\s+/g, " ") || null;
}

/** Whether two spellings name one reader. Sources disagree on punctuation: "R.C. Bray" and "R C Bray" are one. */
export function isSameNarrator(a: string | null | undefined, b: string | null | undefined): boolean {
  const name = normalizeWorkToken(a ?? "");
  return name !== "" && name === normalizeWorkToken(b ?? "");
}

/**
 * Whether a release says this person reads it.
 *
 * The readers its source lists decide. Many sources list none, so the release name is read instead,
 * except where the narrator also wrote the book: a name full of its author says nothing about who
 * reads it.
 */
export function releaseNamesNarrator(
  release: Pick<ReleaseCandidateItem, "title" | "narrators">,
  narrator: string,
  authors: readonly string[],
): boolean {
  if (release.narrators.length > 0) return release.narrators.some((name) => isSameNarrator(name, narrator));
  if (authors.some((author) => isSameNarrator(author, narrator))) return false;
  return namesInWholeWords(release.title, narrator);
}

/** Whole words only, so "Ann Lee" is not found inside "Joann Leeson". */
function namesInWholeWords(text: string, name: string): boolean {
  const wanted = normalizeWorkToken(name);
  if (!wanted) return false;

  const words = text
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .map(normalizeWorkToken)
    .filter(Boolean);
  return words.some((_, start) => {
    let run = "";
    for (let end = start; end < words.length && run.length < wanted.length; end++) run += words[end];
    return run === wanted;
  });
}

/**
 * How many different recordings these releases hold, as far as their sources say.
 *
 * Releases that share a reader count as one recording, because sources list a cast in full or only
 * its lead. Releases that name nobody are not counted: they could be any of the others.
 */
export function countRecordings(releases: readonly Pick<ReleaseCandidateItem, "narrators">[]): number {
  let casts: Set<string>[] = [];
  for (const release of releases) {
    const readers = new Set(release.narrators.map(normalizeWorkToken).filter(Boolean));
    if (readers.size === 0) continue;

    const sharesReader = (cast: Set<string>) => [...cast].some((reader) => readers.has(reader));
    const merged = new Set([...readers, ...casts.filter(sharesReader).flatMap((cast) => [...cast])]);
    casts = [...casts.filter((cast) => !sharesReader(cast)), merged];
  }
  return casts.length;
}
