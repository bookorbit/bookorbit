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
  /** The chapter this file is a copy of: copies of one chapter share it, so a volume counts it once. */
  slot: string;
  /**
   * The release group this file came from, as a stable key even for a chapter held once, so a
   * reader can stay with one group from chapter to chapter. Empty for an unnamed group or a special.
   */
  group: string;
};

const CHAPTER_MARKER = /(?:^|[^\p{L}])(?:c|ch|chap|chapter|chapitre|cap|capitulo|ep|episode|#)\.?[\s_-]*(\d+(?:[.,]\d+)?)(\p{L})?(?!\p{L})/iu;
const SPECIAL_WORDS = /(?:^|[^\p{L}])(?:extras?|bonus|omake|specials?|side[\s_-]?story|afterword|oneshot|one[\s_-]shot)(?!\p{L})/iu;
const BRACKETED = /\[[^\]]*\]|\([^)]*\)|\{[^}]*\}/g;
const VOLUME_TOKEN = /(?:^|[^\p{L}])(?:v|vol|volume|tome)\.?[\s_-]*\d+(?:[.,]\d+)?/giu;
const BARE_NUMBER = /(?:^|[^\p{L}\d.])(\d+(?:\.\d+)?)(\p{L})?(?![\p{L}\d])/gu;
/** A separator between a chapter number and its title, as in `001 - Part 2`. */
const TITLE_SEPARATOR = /^\s*(?:-|–|—|:|_)\s*\S/u;

function fileName(path: string): string {
  return path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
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

type ParsedChapter = {
  number: number;
  suffix: string;
  group: string;
  groupLabel: string | null;
  title: string | null;
  /** Whether a marker such as `c012` or `Chapter 12` named the number, rather than a lone number. */
  marked: boolean;
};

/** What a file name says it is: a chapter, a special such as an omake, or neither, such as a whole volume. */
type FileKind = { kind: "chapter"; parsed: ParsedChapter } | { kind: "special" } | { kind: "other" };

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

/** One key for a group however it is written: `[GroupA] Chapter 1` and `GroupA_Chapter 2` match. */
function groupKey(label: string | null): string {
  return (label ?? "")
    .toLowerCase()
    .replace(/[\s_.\-]+/g, " ")
    .trim();
}

/**
 * What a file name holds: a chapter (`c012`, `Ch. 10.5`, `Chapter 1A`, `#7`, or failing a marker, a
 * lone number outside brackets and volume tokens, `012.cbz`), a special (`Omake`, `Bonus Chapter 1`),
 * or neither. The text before the number, with any bracketed tag, names the release group, so two
 * groups' copies of a chapter can be told apart. A volume token with no chapter marker, `v01`, marks
 * a whole volume, which is neither.
 */
function parseFile(path: string): FileKind {
  const stem = stemOf(path);
  const tags = stem.match(BRACKETED) ?? [];
  const marked = CHAPTER_MARKER.exec(stem);
  if (marked) {
    const prefix = stem.slice(0, marked.index);
    // `Bonus Chapter 1` is an extra that happens to be numbered; `Chapter 225.5_ Afterword` is not.
    if (SPECIAL_WORDS.test(prefix.replace(BRACKETED, " "))) return { kind: "special" };
    return {
      kind: "chapter",
      parsed: {
        number: Number(marked[1].replace(",", ".")),
        suffix: (marked[2] ?? "").toLowerCase(),
        group: groupKey(groupLabelOf(prefix, tags)),
        groupLabel: groupLabelOf(prefix, tags),
        title: titleAfter(stem.slice(marked.index + marked[0].length)),
        marked: true,
      },
    };
  }
  if (SPECIAL_WORDS.test(stem)) return { kind: "special" };
  if (new RegExp(VOLUME_TOKEN.source, "iu").test(stem.replace(BRACKETED, " "))) return { kind: "other" };
  const bare = stem.replace(BRACKETED, " ");
  const numbers = [...bare.matchAll(BARE_NUMBER)];
  // The number written before the title wins over any inside it: `001 - Part 2 - Dawn` is chapter 1.
  // Otherwise the last number is the chapter, so digits in a series name, `Fate 2 012`, are passed over.
  const chosen = numbers.find((match) => TITLE_SEPARATOR.test(bare.slice(match.index + match[0].length))) ?? numbers[numbers.length - 1];
  if (!chosen) return { kind: "other" };
  const prefix = bare.slice(0, chosen.index);
  return {
    kind: "chapter",
    parsed: {
      number: Number(chosen[1]),
      suffix: (chosen[2] ?? "").toLowerCase(),
      group: groupKey(groupLabelOf(prefix, tags)),
      groupLabel: groupLabelOf(prefix, tags),
      title: titleAfter(bare.slice(chosen.index + chosen[0].length)),
      marked: false,
    },
  };
}

function chapterLabel(parsed: ParsedChapter): string {
  return `${parsed.number}${parsed.suffix.toUpperCase()}`;
}

/**
 * The chapters of a volume kept as one book, such as a `Volume 01` folder holding a CBZ per chapter,
 * in reading order: numbered chapters by number (`1`, `1A`, `1.5`, `2`), then specials such as an
 * extra or an omake by name. Every file is listed, so a chapter released by two groups shows twice,
 * side by side, the group with the most chapters in the volume first.
 *
 * A book is read as chapters only when its file names clearly say so, and yields an empty list
 * otherwise: at least two different chapters, every other file a special, and the chapters named
 * one way, all with a marker (`Chapter 3`, `c003`) or all by number alone (`003`). Whole volumes
 * (`v01`, `v02`), a main file beside its extras, and copies of one work (`Issue 1.cbz` beside
 * `Issue 1.cbr`) stay a book of files.
 */
export function comicChapters<T extends ChapterCandidate>(files: readonly T[]): ComicChapter<T>[] {
  const candidates = files
    .filter((file) => (file.role === "content" || file.role === "primary") && !!file.format && isComicFormat(file.format))
    .map((file) => ({ file, kind: parseFile(file.absolutePath) }));
  if (candidates.some(({ kind }) => kind.kind === "other")) return [];
  const chapters = candidates.flatMap(({ file, kind }) => (kind.kind === "chapter" ? [{ file, parsed: kind.parsed }] : []));
  if (new Set(chapters.map(({ parsed }) => parsed.marked)).size > 1) return [];
  if (new Set(chapters.map(({ parsed }) => chapterLabel(parsed))).size < 2) return [];

  const groupSizes = new Map<string, number>();
  const copies = new Map<string, typeof chapters>();
  for (const chapter of chapters) {
    const { parsed } = chapter;
    groupSizes.set(parsed.group, (groupSizes.get(parsed.group) ?? 0) + 1);
    const key = chapterLabel(parsed);
    copies.set(key, [...(copies.get(key) ?? []), chapter]);
  }

  function release(file: T, parsed: ParsedChapter): string | null {
    const same = copies.get(chapterLabel(parsed)) ?? [];
    if (same.length < 2) return null;
    const groupsDiffer = new Set(same.map((copy) => copy.parsed.group)).size > 1;
    return groupsDiffer ? parsed.groupLabel : file.format!.toUpperCase();
  }

  const numbered = chapters
    .sort(
      (a, b) =>
        a.parsed.number - b.parsed.number ||
        a.parsed.suffix.localeCompare(b.parsed.suffix) ||
        (groupSizes.get(b.parsed.group) ?? 0) - (groupSizes.get(a.parsed.group) ?? 0) ||
        formatRank(a.file.format!) - formatRank(b.file.format!) ||
        naturalCompare(a.file.absolutePath, b.file.absolutePath) ||
        a.file.id - b.file.id,
    )
    .map(({ file, parsed }) => {
      const number = chapterLabel(parsed);
      return { file, number, title: parsed.title, release: release(file, parsed), slot: number, group: parsed.group };
    });
  const extras = candidates
    .flatMap(({ file, kind }) => (kind.kind === "special" ? [file] : []))
    .sort((a, b) => naturalCompare(fileName(a.absolutePath), fileName(b.absolutePath)) || a.id - b.id)
    .map((file) => ({ file, number: null, title: stemOf(file.absolutePath), release: null, slot: `extra:${file.id}`, group: "" }));
  return [...numbered, ...extras];
}

/** How many chapters a volume holds, each counted once however many copies of it there are. */
export function comicChapterCount<T extends ChapterCandidate>(files: readonly T[]): number {
  return new Set(comicChapters(files).map((chapter) => chapter.slot)).size;
}

/** {@link comicChapters} as files alone, in reading order. */
export function comicChapterFiles<T extends ChapterCandidate>(files: readonly T[]): T[] {
  return comicChapters(files).map((chapter) => chapter.file);
}

/**
 * How far a volume of chapters is read: the mean of its chapters' progress, with `fileId` at
 * `percentage`. A chapter held in several copies counts once, at its furthest read copy. A file
 * outside the volume's chapters, or a book without chapters, reads as `percentage` alone, which is
 * how every other book is judged.
 */
export function comicVolumePercentage<T extends ChapterCandidate & { percentage: number | null }>(
  files: readonly T[],
  fileId: number,
  percentage: number,
): number {
  const chapters = comicChapters(files);
  if (!chapters.some((chapter) => chapter.file.id === fileId)) return percentage;
  return chapterVolumePercentage(
    chapters.map(({ file, slot }) => ({
      fileId: file.id,
      slot,
      lastReadAt: null,
      percentage: file.id === fileId ? percentage : (file.percentage ?? 0),
    })),
  );
}

/** The mean progress of a volume's chapters, each chapter counted once at its furthest read copy. */
export function chapterVolumePercentage(chapters: readonly ChapterProgress[]): number {
  const slots = new Map<string, number>();
  for (const chapter of chapters) {
    const slot = chapter.slot ?? `file:${chapter.fileId}`;
    slots.set(slot, Math.max(slots.get(slot) ?? 0, chapter.percentage));
  }
  if (slots.size === 0) return 0;
  return [...slots.values()].reduce((sum, read) => sum + read, 0) / slots.size;
}

export type ChapterProgress = {
  fileId: number;
  percentage: number;
  lastReadAt: string | null;
  /** The chapter this file is a copy of; a file without one is its own chapter. */
  slot?: string;
  /** The copy's release group, to keep a reader on the group they were following. */
  group?: string;
};

/**
 * Where a volume of chapters is picked back up, given its chapters in reading order: the chapter
 * read last, or the next unfinished one once that is done, so a reader who stopped between chapters
 * starts the next instead of a last page. A chapter counts as done once any copy of it is finished,
 * and the next chapter opens from the group last read where the volume has it. An unread or
 * finished volume starts at its first chapter.
 */
export function resumeChapterFileId(chapters: readonly ChapterProgress[]): number | null {
  const first = chapters[0];
  if (!first) return null;
  const slotOf = (chapter: ChapterProgress) => chapter.slot ?? `file:${chapter.fileId}`;
  const done = new Set(chapters.filter((chapter) => chapter.percentage >= 100).map(slotOf));
  let last: ChapterProgress | undefined;
  let lastIndex = -1;
  chapters.forEach((chapter, index) => {
    if (chapter.lastReadAt && (!last?.lastReadAt || chapter.lastReadAt > last.lastReadAt)) {
      last = chapter;
      lastIndex = index;
    }
  });
  if (!last) return first.fileId;
  if (last.percentage < 100 && !done.has(slotOf(last))) return last.fileId;
  const unfinished = (chapter: ChapterProgress) => !done.has(slotOf(chapter));
  const next = chapters.slice(lastIndex + 1).find(unfinished) ?? chapters.find(unfinished);
  if (!next) return first.fileId;
  const sameGroup = chapters.find((chapter) => slotOf(chapter) === slotOf(next) && (chapter.group ?? "") === (last!.group ?? ""));
  return (sameGroup ?? next).fileId;
}

/** {@link ChapterProgress} for a volume's chapters, from each file's saved progress. */
export function chapterProgressOf<T extends ChapterCandidate>(
  chapters: readonly ComicChapter<T>[],
  progress: (fileId: number) => { percentage: number | null; lastReadAt: string | null } | undefined,
): ChapterProgress[] {
  return chapters.map(({ file, slot, group }) => {
    const saved = progress(file.id);
    return { fileId: file.id, percentage: saved?.percentage ?? 0, lastReadAt: saved?.lastReadAt ?? null, slot, group };
  });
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
