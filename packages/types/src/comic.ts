import { COMIC_FORMAT_LIST, isComicFormat } from "./book";

/** `GET /cbz/files/:fileId/pages`: how many readable pages a CBZ, CBR or CB7 file has. */
export interface ComicPageCountResponse {
  pageCount: number;
}

type ChapterCandidate = { id: number; format: string | null; role: string; absolutePath: string };

/** A chapter of a volume kept as one book. `number` is null for a special such as an extra or an omake. */
export type ComicChapter<T extends ChapterCandidate = ChapterCandidate> = {
  file: T;
  number: string | null;
  /** The chapter's name from its file name, such as `Afterword` from `Chapter 225.5_ Afterword`. */
  title: string | null;
  /**
   * What tells this copy apart when the volume holds more than one of its chapter, such as two
   * scanlation groups' releases: the group, or the format when one group released it twice. Null
   * for a chapter held once.
   */
  release: string | null;
};

const CHAPTER_MARKER = /(?:^|[^\p{L}])(?:c|ch|chap|chapter|chapitre|cap|capitulo|ep|episode|#)\.?[\s_-]*(\d+(?:[.,]\d+)?)(\p{L})?(?!\p{L})/iu;
const SPECIAL_WORDS = /(?:^|[^\p{L}])(?:extras?|bonus|omake|specials?|side[\s_-]?story|afterword|oneshot|one[\s_-]shot)(?!\p{L})/iu;
const BRACKETED = /\[[^\]]*\]|\([^)]*\)|\{[^}]*\}/g;
const VOLUME_TOKEN = /(?:^|[^\p{L}])(?:v|vol|volume|tome)\.?[\s_-]*\d+(?:[.,]\d+)?/giu;
const BARE_NUMBER = /(?:^|[^\p{L}\d.])(\d+(?:\.\d+)?)(\p{L})?(?![\p{L}\d])/gu;

function fileName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function stemOf(path: string): string {
  const name = fileName(path);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}

function formatRank(format: string): number {
  const index = (COMIC_FORMAT_LIST as readonly string[]).indexOf(format.toLowerCase());
  return index === -1 ? COMIC_FORMAT_LIST.length : index;
}

function naturalCompare(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
}

type ParsedChapter = { number: number; suffix: string; group: string; groupLabel: string | null; title: string | null } | null;

/** What follows the chapter number, without separators or bracketed tags: the chapter's own name. */
function titleAfter(rest: string): string | null {
  const title = rest
    .replace(BRACKETED, " ")
    .replace(/^[\s_.:;,-]+/, "")
    .replace(/\s+/g, " ")
    .trim();
  return title.length > 0 ? title : null;
}

/** A release group as written: a bracketed tag if there is one, else the text before the chapter. */
function groupLabelOf(prefix: string, tags: string[]): string | null {
  const tag = tags.map((t) => t.slice(1, -1).trim()).find((t) => t.length > 0);
  if (tag) return tag;
  const label = prefix
    .replace(BRACKETED, " ")
    .replace(VOLUME_TOKEN, " ")
    .replace(/[\s_.:;,-]+$/, "")
    .replace(/\s+/g, " ")
    .trim();
  return label.length > 0 ? label : null;
}

/**
 * The chapter a file name holds: `c012`, `Ch. 10.5`, `Chapter 1A`, `#7`, or failing a marker, a lone
 * number outside brackets and volume tokens (`012.cbz`). The text before the number, with any
 * bracketed tag, names the release group, so two groups' copies of a chapter can be told apart.
 */
function parseChapter(path: string): ParsedChapter {
  const stem = stemOf(path);
  const marked = CHAPTER_MARKER.exec(stem);
  if (marked) {
    const tags = stem.match(BRACKETED) ?? [];
    const prefix = stem.slice(0, marked.index);
    return {
      number: Number(marked[1].replace(",", ".")),
      suffix: (marked[2] ?? "").toLowerCase(),
      group: `${prefix} ${tags.join(" ")}`.toLowerCase().replace(/\s+/g, " ").trim(),
      groupLabel: groupLabelOf(prefix, tags),
      title: titleAfter(stem.slice(marked.index + marked[0].length)),
    };
  }
  if (SPECIAL_WORDS.test(stem)) return null;
  const bare = stem.replace(BRACKETED, " ").replace(VOLUME_TOKEN, " ");
  const numbers = [...bare.matchAll(BARE_NUMBER)];
  const last = numbers[numbers.length - 1];
  if (!last) return null;
  const tags = stem.match(BRACKETED) ?? [];
  const prefix = bare.slice(0, last.index);
  return {
    number: Number(last[1]),
    suffix: (last[2] ?? "").toLowerCase(),
    group: `${prefix} ${tags.join(" ")}`.toLowerCase().replace(/\s+/g, " ").trim(),
    groupLabel: groupLabelOf(prefix, tags),
    title: titleAfter(bare.slice(last.index + last[0].length)),
  };
}

function chapterLabel(parsed: NonNullable<ParsedChapter>): string {
  return `${parsed.number}${parsed.suffix.toUpperCase()}`;
}

/**
 * The chapters of a volume kept as one book, such as a `Volume 01` folder holding a CBZ per chapter,
 * in reading order: numbered chapters by number (`1`, `1A`, `1.5`, `2`), then specials such as an
 * extra or an omake by name. Every file is a chapter, so a chapter released by two groups is listed
 * twice, side by side, the group with the most chapters in the volume first. A book whose comic
 * archives all share one name, `Issue 1.cbz` beside `Issue 1.cbr`, holds copies of one work rather
 * than chapters, and yields an empty list.
 */
export function comicChapters<T extends ChapterCandidate>(files: readonly T[]): ComicChapter<T>[] {
  const candidates = files
    .filter((file) => (file.role === "content" || file.role === "primary") && !!file.format && isComicFormat(file.format))
    .map((file) => ({ file, parsed: parseChapter(file.absolutePath) }));
  if (new Set(candidates.map(({ file }) => stemOf(file.absolutePath).toLowerCase())).size < 2) return [];

  const groupSizes = new Map<string, number>();
  const copies = new Map<string, typeof candidates>();
  for (const candidate of candidates) {
    const { parsed } = candidate;
    if (!parsed) continue;
    groupSizes.set(parsed.group, (groupSizes.get(parsed.group) ?? 0) + 1);
    const key = `${parsed.number}|${parsed.suffix}`;
    copies.set(key, [...(copies.get(key) ?? []), candidate]);
  }

  function release(file: T, parsed: NonNullable<ParsedChapter>): string | null {
    const same = copies.get(`${parsed.number}|${parsed.suffix}`) ?? [];
    if (same.length < 2) return null;
    const groupsDiffer = new Set(same.map((copy) => copy.parsed!.group)).size > 1;
    return groupsDiffer ? parsed.groupLabel : file.format!.toUpperCase();
  }

  const numbered = candidates
    .flatMap(({ file, parsed }) => (parsed ? [{ file, parsed }] : []))
    .sort(
      (a, b) =>
        a.parsed.number - b.parsed.number ||
        a.parsed.suffix.localeCompare(b.parsed.suffix) ||
        (groupSizes.get(b.parsed.group) ?? 0) - (groupSizes.get(a.parsed.group) ?? 0) ||
        formatRank(a.file.format!) - formatRank(b.file.format!) ||
        naturalCompare(a.file.absolutePath, b.file.absolutePath) ||
        a.file.id - b.file.id,
    )
    .map(({ file, parsed }) => ({ file, number: chapterLabel(parsed), title: parsed.title, release: release(file, parsed) }));
  const extras = candidates
    .flatMap(({ file, parsed }) => (parsed ? [] : [file]))
    .sort((a, b) => naturalCompare(fileName(a.absolutePath), fileName(b.absolutePath)) || a.id - b.id)
    .map((file) => ({ file, number: null, title: stemOf(file.absolutePath), release: null }));
  return [...numbered, ...extras];
}

/** {@link comicChapters} as files alone, in reading order. */
export function comicChapterFiles<T extends ChapterCandidate>(files: readonly T[]): T[] {
  return comicChapters(files).map((chapter) => chapter.file);
}

/**
 * How far a volume of chapters is read: the mean of its chapters' progress, with `fileId` at
 * `percentage`. A file outside the volume's chapters, or a book without chapters, reads as
 * `percentage` alone, which is how every other book is judged.
 */
export function comicVolumePercentage<T extends ChapterCandidate & { percentage: number | null }>(
  files: readonly T[],
  fileId: number,
  percentage: number,
): number {
  const chapters = comicChapterFiles(files);
  if (!chapters.some((chapter) => chapter.id === fileId)) return percentage;
  const total = chapters.reduce((sum, chapter) => sum + (chapter.id === fileId ? percentage : (chapter.percentage ?? 0)), 0);
  return total / chapters.length;
}

export type ChapterProgress = { fileId: number; percentage: number; lastReadAt: string | null };

/**
 * Where a volume of chapters is picked back up, given its chapters in reading order: the chapter
 * read last, or the next unfinished one once that is done, so a reader who stopped between chapters
 * starts the next instead of a last page. An unread or finished volume starts at its first chapter.
 */
export function resumeChapterFileId(chapters: readonly ChapterProgress[]): number | null {
  const first = chapters[0];
  if (!first) return null;
  let last: ChapterProgress | undefined;
  let lastIndex = -1;
  chapters.forEach((chapter, index) => {
    if (chapter.lastReadAt && (!last?.lastReadAt || chapter.lastReadAt > last.lastReadAt)) {
      last = chapter;
      lastIndex = index;
    }
  });
  if (!last) return first.fileId;
  if (last.percentage < 100) return last.fileId;
  const next = chapters.slice(lastIndex + 1).find((chapter) => chapter.percentage < 100) ?? chapters.find((chapter) => chapter.percentage < 100);
  return (next ?? first).fileId;
}

export const COMIC_CHAPTER_VIEWS = ["grid", "list"] as const;
export type ComicChapterView = (typeof COMIC_CHAPTER_VIEWS)[number];
/** Most series a user can hold a chapter view for; the oldest choice drops first past it. */
export const COMIC_CHAPTER_VIEW_MAX_ENTRIES = 2000;

/**
 * `user-preferences/comic-chapter-views`: the chapter view a user picked, per series. A volume with
 * no series is keyed by its book instead. Keys are `series:<id>` or `book:<id>`.
 */
export interface ComicChapterViewPreferences {
  views: Record<string, ComicChapterView>;
}

export function comicChapterViewKey(seriesId: number | null | undefined, bookId: number): string {
  return seriesId ? `series:${seriesId}` : `book:${bookId}`;
}
