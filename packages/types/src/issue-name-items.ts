import {
  DATE_FILLERS,
  DOUBTFUL_MONTHS,
  DOUBTFUL_SEASONS,
  DOUBTFUL_SPECIAL_WORDS,
  foldWord,
  MONTHS,
  NOISE_WORDS,
  ORDINAL_ENDINGS,
  RANGE_WORDS,
  SEASONS,
  SPECIAL_PAIRS,
  SPECIAL_WORDS,
  WEEK_WORDS,
} from "./issue-name-words";

/** What stands between two items. A tight dash joins ("2024-03"), a spaced one separates ("64 - April"), `|` is a bracket or the like. */
export type Gap = "" | " " | "." | "-" | "/" | " - " | "&" | "|";

/**
 * What an item can be, in one letter, so that date patterns can be written over the letters of a whole name:
 *
 * - `Y` a year, `C` YYYYMMDD, `c` YYYYMM, `D` 1 to 31, `d` the same glued to a word (ACE01), `o` an ordinal (16th),
 *   `z` two digits that are no day, `a` a year with an apostrophe ('87), `n` any other number
 * - `M` a month, `m` a doubtful one, `S` and `s` a season, `K` "week", `w` and `q` those letters alone
 * - `j` `g` `h` `i` `e` the characters for year, month, day, issue and "number" in Chinese, Japanese and Korean
 * - `f` a filler (of), `+` a range word (to), `k` a special keyword, `_` any other word
 * - `N` the magazine's name, `X` something already read, `u` numbers that look like a date and are none
 */
export type Mark = string;

/** A word or a number of a name. */
export type Item = {
  kind: "word" | "number";
  text: string;
  /** The text as `foldWord` leaves it. */
  key: string;
  /** Null for a word. */
  value: number | null;
  /** Its index among the items. */
  place: number;
  start: number;
  gap: Gap;
  /** A dot follows, as in "n. 5". */
  isShort: boolean;
  mark: Mark;
};

export type NumberItem = Item & { kind: "number"; value: number };

/** No file system allows a longer name, so the cut only bounds the work on hostile input. Titles share it. */
export const MAX_NAME_LENGTH = 1000;

const MIN_YEAR = 1800;
const MAX_YEAR = 2100;
/** In a typed date nothing but the year has four digits, so it may be as old as a stored one. */
const MIN_TYPED_YEAR = 1000;

export const isNumber = (item: Item | undefined): item is NumberItem => item?.kind === "number";

/** Whether an item has one of these marks. */
export function is(item: Item, marks: string): boolean;
export function is(item: Item | undefined, marks: string): item is Item;
export function is(item: Item | undefined, marks: string): boolean {
  return item !== undefined && marks.includes(item.mark);
}

/** Whether nothing stands between an item and the one before it. */
export function isGlued(item: Item): boolean;
export function isGlued(item: Item | undefined): item is Item;
export function isGlued(item: Item | undefined): boolean {
  return item !== undefined && item.gap === "" && item.place > 0;
}

export const isTight = (gap: Gap): boolean => gap === "-" || gap === "/";
export const isBoundary = (gap: Gap): boolean => gap === "|" || gap === " - ";
/** Whether a number and the one after it are written as one: "32.03", "2024-03". */
export const isJoined = (gap: Gap): boolean => gap === "." || isTight(gap);
export const isYear = (value: number): boolean => value >= MIN_YEAR && value <= MAX_YEAR;
const isTypedYear = (value: number): boolean => value >= MIN_TYPED_YEAR && value < 2200;
export const isMonth = (value: number): boolean => value >= 1 && value <= 12;

export function isRealDay(year: number, month: number, day: number): boolean {
  return isMonth(month) && day >= 1 && day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** The digits without leading zeros. */
export const plain = (digits: string): string => digits.replace(/^0+(?=\d)/, "");

const TOKEN =
  /[#№]|[Nn][°º]|\d+|[年년月월日일号號期호第제]|(?:(?![年년月월日일号號期호第제])[\p{L}\p{M}])+(?:['’ʼ](?:(?![年년月월日일号號期호第제])[\p{L}\p{M}])+)*/gu;
/** "EGM²" and "EGM2" are one name. */
const RAISED_DIGITS = /[²³¹⁰⁴-⁹₀-₉]/g;
/** "AmigaFormatSpecial" is three words. */
const CAMEL_CASE = /(?<=\p{Ll})(?=\p{Lu})/u;

const CJK_MARKS = { j: "年년", g: "月월", h: "日일", i: "号號期호", e: "第제" };
const marked = (words: Iterable<string>, mark: Mark) => [...words].map((word) => [word, mark] as const);

/** A word in several lists means what the last one says. */
const WORD_MARKS: ReadonlyMap<string, Mark> = new Map([
  ...Object.entries(CJK_MARKS).flatMap(([mark, characters]) => marked(characters, mark)),
  ...marked(["w"], "w"),
  ...marked(["q"], "q"),
  ...marked(DATE_FILLERS, "f"),
  ...marked(RANGE_WORDS, "+"),
  ...marked(SPECIAL_WORDS, "k"),
  ...marked(DOUBTFUL_SPECIAL_WORDS, "k"),
  ...marked(WEEK_WORDS, "K"),
  ...marked(DOUBTFUL_SEASONS.keys(), "s"),
  ...marked(SEASONS.keys(), "S"),
  ...marked(DOUBTFUL_MONTHS.keys(), "m"),
  ...marked(MONTHS.keys(), "M"),
]);

/** Cuts a name, or a date a person typed, into its words and numbers. */
export function itemsOf(name: string, isTyped = false): Item[] {
  const source = name.replace(RAISED_DIGITS, (digit) => digit.normalize("NFKC"));
  const items: Item[] = [];
  let end = 0;
  for (const match of source.matchAll(TOKEN)) {
    for (const text of CAMEL_CASE.test(match[0]) ? match[0].split(CAMEL_CASE) : [match[0]]) {
      const start = Math.max(end, match.index);
      const rawGap = source.slice(end, start);
      const key = foldWord(text);
      const previous = items.at(-1);
      end = start + text.length;
      if (rawGap === "" && previous?.mark === "D" && ORDINAL_ENDINGS.has(key)) {
        previous.mark = "o";
        continue;
      }
      if (previous) previous.isShort = rawGap.startsWith(".");
      const value = /^\d/.test(text) ? Number(text) : null;
      const mark = value === null ? (WORD_MARKS.get(key) ?? "_") : numberMark(text, value, rawGap, isTyped);
      items.push({
        kind: value === null ? "word" : "number",
        text,
        key,
        value,
        place: items.length,
        start,
        gap: readGap(rawGap),
        isShort: false,
        mark,
      });
    }
  }
  for (const item of items) {
    if (isSpecialPair(items[item.place - 1], item)) items[item.place - 1]!.mark = item.mark = "k";
  }
  return items;
}

export function isSpecialPair(first: Item | undefined, second: Item): boolean {
  return first !== undefined && SPECIAL_PAIRS.some(([a, b]) => a.has(first.key) && b.has(second.key));
}

function readGap(raw: string): Gap {
  if (raw === "") return "";
  if (/[^\s_.,'’‘`´°&+・·\p{Pd}−~/\\∕⁄／:]/u.test(raw)) return "|";
  if (/[&+・·]/u.test(raw)) return "&";
  const isSpaced = /[\s_]/.test(raw);
  // A colon is how macOS stores a slash typed into a file name.
  if (/[/\\∕⁄／:]/u.test(raw)) return isSpaced ? " - " : "/";
  if (/[\p{Pd}−~]/u.test(raw)) return isSpaced ? " - " : "-";
  return raw === "." ? "." : " ";
}

function numberMark(text: string, value: number, rawGap: string, isTyped: boolean): Mark {
  const canBeYear = isTyped ? isTypedYear : isYear;
  switch (text.length) {
    case 1:
      return value === 0 ? "n" : "D";
    case 2:
      if (/['’‘`´]$/.test(rawGap)) return "a";
      return value >= 1 && value <= 31 ? "D" : "z";
    case 4:
      return canBeYear(value) ? "Y" : "n";
    case 6:
    case 8: {
      const [year, month] = [Number(text.slice(0, 4)), Number(text.slice(4, 6))];
      if (!canBeYear(year)) return "n";
      if (text.length === 8) return isRealDay(year, month, Number(text.slice(6))) ? "C" : "n";
      // Up to 53, as an issue number in a year of weeks.
      return month >= 1 && month <= 53 ? "c" : "n";
    }
    default:
      return "n";
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Cleaning
// ---------------------------------------------------------------------------------------------------------------------

const KNOWN_EXTENSION = /\.(?:pdf|epub|kepub|cbz|cbr|cb7|cbt|mobi|azw3?|fb2|djvu|zip)$/i;
const EDGE = /[\s\p{Pd}−_,;:·|~&/]/u;

export const hasLetterOrDigit = (text: string): boolean => /[\p{L}\p{N}]/u.test(text);

const wordsOf = (text: string): string[] => text.split(/[^\p{L}\p{N}]+/u).filter(Boolean);

export function trimEdges(text: string): string {
  let [start, end] = [0, text.length];
  // ".net" is a magazine.
  const opensName = (index: number) => text[index] === "." && /^\p{L}/u.test(text.slice(index + 1, index + 3));
  while (start < end && (EDGE.test(text[start]!) || ".)]}".includes(text[start]!)) && !opensName(start)) start++;
  while (end > start && (EDGE.test(text[end - 1]!) || "([{".includes(text[end - 1]!))) end--;
  return text.slice(start, end);
}

/**
 * Turns underscores, and the dots of "Radio.Times.2025" but not of "N.E.S.T.", into spaces. `whole` is the name that
 * `text` is a part of.
 */
export function tidy(text: string, whole = text): string {
  const dotsAreSpaces = !/\s/.test(whole) && /\p{L}{2}\.\S|\S\.\p{L}{2}/u.test(whole);
  const spaced = (dotsAreSpaces ? text.replace(/\./g, " ") : text).replace(/_/g, " ");
  return trimEdges(spaced.split(/\s+/).filter(Boolean).join(" "));
}

function cleanName(name: string): string {
  return withoutNoise(
    name
      .slice(0, MAX_NAME_LENGTH)
      .normalize("NFC")
      .replace(/\p{Cc}/gu, " ")
      // Invisible marks, but not the two joiners that some scripts are written with.
      .replace(/\p{Cf}/gu, (mark) => (mark.charCodeAt(0) === 0x200c || mark.charCodeAt(0) === 0x200d ? mark : ""))
      .replace(/[０-９]/g, (digit) => String.fromCharCode(digit.charCodeAt(0) - 0xfee0)),
  );
}

/** Drops what a release or an export added: "[Digital]", "(True PDF)", "PDF-GRP", " - calibre". */
function withoutNoise(text: string): string {
  const isNoise = (word: string) => NOISE_WORDS.has(foldWord(word));
  const isAboutIssue = (tag: string) => itemsOf(tag).some((item) => is(item, "YCcMSk") || item.key === "#");
  const untagged = text
    .replace(/\[[^[\]]*\]|\{[^{}]*\}/g, (tag) => (isAboutIssue(tag) ? tag : " "))
    .replace(/\([^()]*\)/g, (tag) => (wordsOf(tag).every(isNoise) ? " " : tag));
  if (!hasLetterOrDigit(untagged)) return text;

  const words = wordsOf(untagged);
  // A group's tag follows the format: "PDF-GRP".
  const hasGroup = words.at(-2)?.toLowerCase() === "pdf" && untagged.endsWith(`-${words.at(-1)}`);
  if (!hasGroup && !isNoise(words.at(-1)!)) return untagged;
  const items = itemsOf(untagged);
  const firstNumber = items.findIndex(isNumber);
  let end = hasGroup ? items.length - 1 : items.length;
  while (end - 1 > firstNumber && isNoise(items[end - 1]!.text) && !isGlued(items[end - 1])) end--;
  return firstNumber >= 0 && end < items.length ? untagged.slice(0, items[end]!.start) : untagged;
}

export function cleanFile(name: string): string {
  let stem = name;
  while (KNOWN_EXTENSION.test(stem) && stem.lastIndexOf(".") > 0) stem = stem.slice(0, stem.lastIndexOf("."));
  return cleanName(stem);
}

/** The trailing "(412)" of a calibre folder is the book's id there. "Wired (2024)" keeps its year. */
export function cleanFolder(name: string): string {
  const folder = cleanName(name);
  const id = /\s\((\d{1,9})\)\s?$/.exec(folder);
  return id && (!isYear(Number(id[1])) || folder[id.index - 1] === "]") ? folder.slice(0, id.index) : folder;
}
