import {
  daysOfPair,
  findDates,
  isDouble,
  isoDay,
  isOpen,
  issueDateOf,
  pointOf,
  sameDate,
  spanOf,
  withYear,
  yearOf,
  type BesidePart,
  type DatePart,
  type Found,
  type PairPart,
  type SpanPart,
} from "./issue-name-dates";
import {
  cleanFile,
  cleanFolder,
  hasLetterOrDigit,
  is,
  isBoundary,
  isGlued,
  isJoined,
  isMonth,
  isNumber,
  isRealDay,
  isSpecialPair,
  isTight,
  isYear,
  itemsOf,
  MAX_NAME_LENGTH,
  plain,
  tidy,
  trimEdges,
  type Gap,
  type Item,
} from "./issue-name-items";
import {
  ARTICLES,
  COLLECTION_WORDS,
  CONTAINER_HELPERS,
  CONTAINER_WORDS,
  DECADE_WORDS,
  DOUBTFUL_SPECIAL_WORDS,
  EDITION_MARKERS,
  foldWord,
  ISSUE_MARKERS,
  NAMES_THAT_LOOK_LIKE_MONTHS,
  NUMBERED_SPECIALS,
  PART_WORDS,
  PLAIN_FILE_WORDS,
  QUARTERLY_WORDS,
  REGIONS,
  SORTING_HELPERS,
  SORTING_WORDS,
  SPECIAL_COMPANIONS,
  VOLUME_MARKERS,
} from "./issue-name-words";
import {
  ISSUE_LABEL_MAX_LENGTH,
  ISSUE_NAME_SHAPES,
  ISSUE_SHAPE_ANSWERS,
  type IssueDate,
  type IssueNameAnswer,
  type IssueNameFields,
  type IssueNameReading,
  type IssueNameShape,
  type IssueNameTwoWay,
  type IssueNaming,
  type IssueShapeDecision,
} from "./periodical";
import { isValidSeriesIndex } from "./series-index";

const MAX_TYPED_LENGTH = 100;
/** Folders further up say nothing about a file. */
const MAX_FOLDERS = 16;

// ---------------------------------------------------------------------------------------------------------------------
// Numbers
// ---------------------------------------------------------------------------------------------------------------------

type Numbers = { number: string | null; numberEnd: string | null; volume: string | null };

/** `doubtful` is a number that may be a year, as in "No. 1950". */
type MarkedNumbers = Numbers & { first: Item | null; doubtful: Item | null };

type Marker = "volume" | "issue";

/** What a word or sign says about the number after it. */
function markerOf(items: Item[], place: number): Marker | null {
  const [before, item, next] = [items[place - 1], items[place]!, items[place + 1]];
  if (isNumber(item) || is(item, "XN") || !next) return null;
  if (item.key === "#" || item.key === "№") return isGlued(item) && !isGlued(next) ? null : "issue";
  if (item.mark === "e") return isGlued(next) ? "issue" : null;
  if (item.key === "v") return isGlued(next) || item.isShort ? "volume" : null;
  if (item.key === "n") return is(before, "X") || item.isShort ? "issue" : null;
  // Czech "č. 12". Without its accent the letter means nothing.
  if (/^[čČ]$/.test(item.text)) return item.isShort ? "issue" : null;
  if (item.mark === "k") return NUMBERED_SPECIALS.has(item.key) ? "issue" : null;
  if (VOLUME_MARKERS.has(item.key)) return "volume";
  return ISSUE_MARKERS.has(item.key) ? "issue" : null;
}

/** Reads the numbers a word or sign announces: "#17", "Nr. 7-8", "Vol 5 No 3", "v5n3", "Issue 34.02", "第12期". */
function readMarkedNumbers(items: Item[]): MarkedNumbers {
  const result: MarkedNumbers = { number: null, numberEnd: null, volume: null, first: null, doubtful: null };
  const take = (first: number, last: number) => {
    for (const item of items.slice(first, last + 1)) {
      // "Special Issue 5" and "Sonderheft 5" keep their words for the label.
      if (item.mark !== "k" && !(is(items[item.place - 1], "k") && SPECIAL_COMPANIONS.has(item.key))) item.mark = "X";
    }
    result.first ??= items[first]!;
  };
  for (const item of items) {
    const counter = items[item.place + 1];
    if (result.number === null && is(item, "Ddzn") && is(counter, "i") && isGlued(counter)) {
      result.number = plain(item.text);
      take(is(items[item.place - 1], "e") ? item.place - 1 : item.place, counter.place);
      continue;
    }
    const marker = markerOf(items, item.place);
    if (marker === null) continue;
    let place = item.place + 1;
    while (marker === "issue" && markerOf(items, place) === "issue") place++;
    const value = items[place];
    if (!isNumber(value) || is(value, "X") || isBoundary(value.gap) || value.text.length > 8) continue;
    const meaning = meaningOf(items, value, marker);
    if (meaning === "date") take(item.place, place - 1);
    else if (meaning === "doubtful") [result.first, result.doubtful] = [result.first ?? item, result.doubtful ?? value];
    else if (meaning === "number") take(item.place, readMarkedValue(items, value, marker, result));
  }
  return result;
}

/** Whether the value after a marker is its number, or a year or date that no marker should take. */
function meaningOf(items: Item[], value: Item, marker: Marker): "number" | "date" | "doubtful" | "name" {
  const [word, next, last] = [items[value.place - 1]!, items[value.place + 1], items[value.place + 2]];
  // A volume that is a year or a whole date is a year or a date.
  if (is(value, "Cc") || (is(value, "Y") && marker === "volume")) return "date";
  const isWholeDate = isNumber(next) && isJoined(next.gap);
  if (!is(value, "Y")) return isWholeDate && next.text.length <= 2 && is(last, "Y") && last.gap === next.gap ? "date" : "number";
  // "LWN Weekly Edition 2024-03-14" keeps its name, "Ausgabe 2024" is the one of 2024, "No. 1950" stays open.
  if (EDITION_MARKERS.has(word.key) || is(word, "k")) return isWholeDate ? "name" : "date";
  return isWholeDate || is(items[word.place - 1], "k") ? "date" : "doubtful";
}

/** Reads a number with its marker and returns the place of the last item it used. */
function readMarkedValue(items: Item[], value: Item, marker: Marker, result: MarkedNumbers): number {
  const next = items[value.place + 1];
  const second = isNumber(next) && !is(next, "Y") && next.text.length <= 4 ? next : null;
  const first = plain(value.text);
  if (result.number === null && second?.gap === "." && second.text.length <= 2) {
    // WIRED prints "34.02" for volume 34, number 2. "34.5" is a number.
    if (second.text.length === 2) [result.volume, result.number] = [first, plain(second.text)];
    else result.number = `${first}.${second.text}`;
    return second.place;
  }
  if (marker === "volume") {
    const hasNumber = second !== null && isTight(second.gap) && second.text.length <= 3 && result.number === null;
    result.volume ??= first;
    if (hasNumber) result.number = plain(second.text);
    return hasNumber ? second.place : value.place;
  }
  const isFirst = result.number === null;
  result.number ??= first;
  if (!isFirst || second === null || !isDouble(value, second)) return value.place;
  result.numberEnd = plain(second.text);
  return second.place;
}

/** "BEEBUG0205" below "Volume 02": volume 2, number 5. */
function readGluedVolume(items: Item[], folderVolume: string, result: MarkedNumbers): void {
  const prefix = folderVolume.padStart(2, "0");
  const item = items.find(({ mark, text }) => "nY".includes(mark) && text.length === 4 && text.startsWith(prefix) && !text.endsWith("00"));
  if (!item) return;
  item.mark = "X";
  result.first ??= item;
  [result.volume, result.number] = [folderVolume, plain(item.text.slice(2))];
}

/** The number that no word announces but whose position says it is the issue's: "Retro Gamer 255", "ACE01-Oct87". */
function findLooseNumber(items: Item[], dates: Found[], nameEnd: number, seriesIsKnown: boolean): Item | null {
  const startsDate = (item: Item | undefined) => item !== undefined && (is(item, "Y") || dates.some((date) => date.first === item.place));
  const candidates = items.filter((item) => mayBeNumber(items, item));
  const followsName = (item: Item) => item.place === nameEnd + 1 || is(items[item.place - 1], "k");
  const ends = (item: Item) => {
    const after = items[item.place + 1];
    return !after || isBoundary(after.gap) || is(after, "Xk");
  };
  return (
    candidates.find((item) => seriesIsKnown && followsName(item) && ends(item)) ??
    candidates.find((item) => item.place > 0 && startsDate(items[item.place + 1])) ??
    // After a date, 1 to 31 could be a day or a copy.
    candidates.find(
      (item) => item === items.at(-1) && (item.place > 0 || seriesIsKnown) && (dates.length === 0 || item.value! > 31 || item.text.length > 2),
    ) ??
    null
  );
}

function mayBeNumber(items: Item[], item: Item): boolean {
  // "0205" may be volume 2, number 5.
  if (!is(item, "Ddzn") || item.text.length > 4 || /^0[1-9]\d\d$/.test(item.text)) return false;
  const [before, after] = [items[item.place - 1], items[item.place + 1]];
  const isEntangled = (other: Item | undefined, gap: Gap) => {
    if (!isNumber(other) || is(other, "XN")) return false;
    // "117-1985" is a number and its year, but the 1216 of "2024 1216" may be a day.
    return is(other, "Y") ? item.text.length !== 3 && !isBoundary(gap) : isJoined(gap) || gap === "&";
  };
  if (isEntangled(before, item.gap) || (after && isEntangled(after, after.gap))) return false;
  if (isGlued(after) && !isNumber(after) && !is(after, "kX")) return false;
  if (before && PART_WORDS.has(before.key)) return false;
  return true;
}

// ---------------------------------------------------------------------------------------------------------------------
// One name, read by itself
// ---------------------------------------------------------------------------------------------------------------------

type TextReading = Numbers & {
  source: string;
  items: Item[];
  nameFound: boolean;
  dates: Found[];
  /** A month, season or week without its year. */
  open: DatePart | null;
  /** The only year left when there is no date. */
  year: number | null;
  /** The year may belong to the number beside it, or the name holds several. */
  yearIsUnclear: boolean;
  /** A number without a marker, which may be a part of the date. Also the `number` then. */
  loose: string | null;
  /** Digits are left that nothing explains. */
  hasUnread: boolean;
  special: boolean;
  /** The place where the issue starts; the words before it can name the magazine. -1 when nothing does. */
  issueStart: number;
};

type TextOptions = { names?: readonly string[]; seriesIsKnown?: boolean; folderVolume?: string | null };

function readText(source: string, { names = [], seriesIsKnown = false, folderVolume = null }: TextOptions = {}): TextReading {
  const items = itemsOf(source);
  const nameEnd = markName(items, names);
  settleDoubtfulMarks(items, nameEnd, seriesIsKnown);

  const code = markSpecialCode(items);
  const marked = readMarkedNumbers(items);
  if (marked.number === null && folderVolume !== null) readGluedVolume(items, folderVolume, marked);
  if (!seriesIsKnown) markNumberOfName(items);
  const { doubtful } = marked;
  if (doubtful) doubtful.mark = "u";
  const found = findDates(items, { mayFollowName: nameEnd < 0, numberIsKnown: marked.number !== null });
  const dates = found.filter((date) => !isOpen(date.part));
  if (doubtful && marked.number === null && dates.some((date) => date.part.kind !== "unclear")) {
    // "No. 1950" is a number where the name has a date as well.
    marked.number = plain(doubtful.text);
    doubtful.mark = "X";
  }

  const years = items.filter((item) => is(item, "Y") && isOwnYear(items, item));
  const loose = marked.number === null && !doubtful ? findLooseNumber(items, dates, nameEnd, seriesIsKnown) : null;
  if (loose) loose.mark = "X";
  const special = findSpecial(items, found, seriesIsKnown);
  const year = dates.length === 0 ? (years[0] ?? null) : null;
  const unread = items.filter((item) => isNumber(item) && is(item, "Ddznou"));
  const isBeside = (item: Item) =>
    unread.some((other) => Math.abs(other.place - item.place) === 1 && !isBoundary((other.place > item.place ? other : item).gap));
  const dateLike = unread.find((item) => item.text.length > 4 || (isNumber(items[item.place + 1]) && isJoined(items[item.place + 1]!.gap)));
  const starts = [...found.map((date) => date.first), ...[year, marked.first, loose, code, special, dateLike].flatMap((item) => item?.place ?? [])];

  return {
    source,
    items,
    nameFound: nameEnd >= 0,
    number: marked.number ?? (loose && plain(loose.text)),
    numberEnd: marked.numberEnd,
    volume: marked.volume,
    dates,
    open: found.find((date) => isOpen(date.part))?.part ?? null,
    year: year?.value ?? null,
    yearIsUnclear: doubtful?.mark === "u" || years.some((item) => item.value !== years[0]!.value || isBeside(item)),
    loose: loose?.text ?? null,
    hasUnread: unread.length > 0,
    special: code !== null || special !== null,
    issueStart: starts.length > 0 ? Math.min(...starts) : -1,
  };
}

/** Marks the magazine's name, so that the numbers in "Area 51" or "Total Film 2000" are never read. Returns its last place, or -1. */
function markName(items: Item[], names: readonly string[]): number {
  const joined = items.map((item) => item.key).join("");
  for (const name of names) {
    let offset = 0;
    for (const first of items) {
      if (joined.startsWith(name, offset)) {
        let last = first.place;
        let length = first.key.length;
        while (length < name.length) length += items[++last]!.key.length;
        // "The Economist 2024-03-16" below "The Economist 2024": that year is the date's.
        const next = items[last + 1];
        if (is(items[last], "Y") && isNumber(next) && isJoined(next.gap)) last--;
        if (length === name.length && last >= first.place && (first.place === 0 || isBoundary(first.gap) || !/^\d+$/.test(name))) {
          for (const item of items.slice(first.place, last + 1)) item.mark = "N";
          return last;
        }
      }
      offset += first.key.length;
    }
  }
  return -1;
}

/** Settles the marks that depend on the neighbours. */
function settleDoubtfulMarks(items: Item[], nameEnd: number, seriesIsKnown: boolean): void {
  for (const item of items) {
    const [before, after] = [items[item.place - 1], items[item.place + 1]];
    if (is(item, "s")) item.mark = seriesIsKnown && item.place === nameEnd + 1 ? "S" : "_";
    if (item.place === 0 && (is(item, "m") || NAMES_THAT_LOOK_LIKE_MONTHS.has(item.key))) item.mark = "_";
    const opensDate = isGlued(after) && is(after, "Mm");
    if (is(item, "D") && isGlued(item) && !isNumber(before) && is(before, "_Nkf+") && !opensDate) item.mark = "d";
  }
}

/** "T3 March 2024" and "Cine21" are names that end in a number. "ACE01", "MagPi150" and "ACE17-Nov88" are numbered. */
function markNumberOfName(items: Item[]): void {
  const number = items.find((item) => is(item, "Dzd") && isGlued(item) && is(items[item.place - 1], "_"));
  if (number && /^[1-9]/.test(number.text) && !isTight(items[number.place + 1]?.gap ?? " ")) number.mark = "N";
}

/** "SP1 High School Yearbook Parody". */
function markSpecialCode(items: Item[]): Item | null {
  const code = items.find((item) => item.key === "sp" && isGlued(items[item.place + 1]) && is(items[item.place + 1], "Ddz"));
  if (code) code.mark = items[code.place + 1]!.mark = "X";
  return code ?? null;
}

/** "Wired2024" names its year; the 1993 of "GetTheMostOutOfYourAmiga1993" belongs to the words. */
function isOwnYear(items: Item[], year: Item): boolean {
  let first = year;
  while (isGlued(first)) first = items[first.place - 1]!;
  return first === year || first.place === 0 || items.slice(first.place, year.place).some((item) => is(item, "NX"));
}

/** The first word that makes the issue a special. */
function findSpecial(items: Item[], dates: Found[], seriesIsKnown: boolean): Item | null {
  const firstDate = dates[0]?.first ?? -1;
  const hasSeason = dates.some(({ part }) => part.kind === "span" && part.label !== null) || items.some((item) => is(item, "S"));
  const isQuarterly = (item: Item) => seriesIsKnown && hasSeason && is(item, "_") && QUARTERLY_WORDS.has(item.key);
  const special = items.find((item) => {
    if (!is(item, "k") && !isQuarterly(item)) return false;
    // Without a folder, a name that opens with "Special" is the magazine's.
    if (!seriesIsKnown && item.place === 0) return false;
    if (!DOUBTFUL_SPECIAL_WORDS.has(item.key)) return true;
    const after = items.slice(item.place + 1).find((next) => isBoundary(next.gap) || !(is(next, "k") || SPECIAL_COMPANIONS.has(next.key)));
    // "1985-05 Special Effects" is a cover story, "Special Report 1985-05" and "1985-05 Special" are specials.
    const isSentence = after !== undefined && !isBoundary(after.gap) && !isNumber(after) && !is(after, "X");
    const followsName = is(items[item.place - 1], "N") || isNumber(items[item.place - 1]);
    return !isSentence || item.place < firstDate || (followsName && isTight(after.gap));
  });
  return special ?? null;
}

// ---------------------------------------------------------------------------------------------------------------------
// The magazine's name
// ---------------------------------------------------------------------------------------------------------------------

/** `names` are the spellings to look for in a path, folded and without spaces, longest first. */
type Magazine = { name: string; names: readonly string[] };

function magazineOf(name: string): Magazine {
  const full = itemsOf(name).map((item) => item.key);
  const spellings = [full];
  const shorten = (words: ReadonlySet<string>, isLeft: boolean) => {
    const shorter = spellings.filter((keys) => keys.length > 1 && words.has(isLeft ? keys[0]! : keys.at(-1)!));
    spellings.push(...shorter.map((keys) => (isLeft ? keys.slice(1) : keys.slice(0, -1))));
  };
  shorten(ARTICLES, true);
  shorten(REGIONS, false);
  shorten(CONTAINER_WORDS, false);
  // "Wired Scans" and "Wired Back Issues" hold files named "Wired 2024-03".
  shorten(SORTING_WORDS, false);
  shorten(SORTING_WORDS, false);
  const joined = spellings
    .map((keys) => keys.join(""))
    .filter((spelling, index) => (index === 0 ? spelling.length > 0 : spelling.length > 1 && !ARTICLES.has(spelling)));
  return { name, names: [...new Set(joined)].sort((a, b) => b.length - a.length) };
}

type Folder =
  /** Says something about the issue, or sorts one magazine's files. */
  | { role: "issue" | "container" | "region" }
  | { role: "year"; year: number }
  /** `year` is one at the end of the name that may belong to the issues: "The Economist 2024". */
  | { role: "name"; name: string; year: number | null };

function readFolder(folder: string): Folder {
  const items = itemsOf(folder);
  const words = items.filter((item) => !isNumber(item)).map((item) => item.key);
  const numbers = items.filter(isNumber);
  const whole: Folder = { role: "name", name: tidy(folder), year: null };
  if (items.length === 0) return hasLetterOrDigit(folder) ? whole : { role: "issue" };
  if (words.length === 0) return readNumberFolder(items);
  if (isDecade(items)) return { role: "issue" };
  if (items.length === 1 && REGIONS.has(words[0]!)) return { role: "region" };
  if (isContainer(items)) return { role: "container" };
  if ((numbers.length === 0 && words.every((word) => SORTING_WORDS.has(word))) || isSpecials(items)) return { role: "issue" };

  const reading = readText(folder);
  if (!hasOtherWords(reading)) return { role: "issue" };
  const collected = collectedName(reading);
  // "Magazines 2024 Pack" holds magazines.
  if (collected !== null) return isContainer(itemsOf(collected)) ? { role: "container" } : { role: "name", name: collected, year: null };
  if (reading.issueStart === 0) return opensWithIssue(reading) ? { role: "issue" } : whole;
  const lead = leadOf(reading);
  if (lead === null) return whole;
  const namesIssue = reading.dates.length > 0 || reading.volume !== null || (reading.number !== null && reading.loose === null);
  const last = reading.items.at(-1)!;
  if (namesIssue) return { role: "name", name: lead, year: null };
  if (!is(last, "Y") || reading.yearIsUnclear) return whole;
  return last.gap === "|" ? { role: "name", name: lead, year: null } : { ...whole, year: last.value };
}

/** The "Wired" of "Wired 2024 Complete Collection" and "Wired Full Run 1993-2024": a year and the words for a set end the name. */
function collectedName(reading: TextReading): string | null {
  const { items } = reading;
  const isYearItem = (item: Item) => isNumber(item) && item.text.length === 4 && isYear(item.value);
  const endsName = (item: Item) => isYearItem(item) || SORTING_WORDS.has(item.key) || COLLECTION_WORDS.has(item.key);
  let start = items.length;
  while (start > 0 && endsName(items[start - 1]!)) start--;
  const year = items.findIndex((item) => item.place >= start && isYearItem(item));
  // "Vogue Collections 2024": one such word before the year is a part of the name.
  if (year === start + 1) start = year;
  const isCollection = year >= 0 && items.slice(start).some((item) => COLLECTION_WORDS.has(item.key));
  return isCollection ? leadOf({ ...reading, issueStart: start }) : null;
}

/** "2600" and "5280" are magazines, "1928", "07" and "1920-1929" are not. */
function readNumberFolder(items: Item[]): Folder {
  const { mark, text, value } = items[0]!;
  if (items.length > 1 || text.length !== 4) return { role: "issue" };
  return mark === "Y" ? { role: "year", year: value! } : { role: "name", name: text, year: null };
}

/** "Magazines 2024" holds magazines, "1843 Magazine" is one. */
function isContainer(items: Item[]): boolean {
  const words = items.filter((item) => !isNumber(item)).map((item) => item.key);
  const holdsMagazines =
    words.some((word) => CONTAINER_WORDS.has(word)) && words.every((word) => CONTAINER_WORDS.has(word) || CONTAINER_HELPERS.has(word));
  const isNumberedName = isNumber(items[0]) && words.join(" ") === "magazine";
  return holdsMagazines && !isNumberedName && items.every((item) => !isNumber(item) || is(item, "Y"));
}

/** "Specials", "Summer Specials", "Annuals 1990-1999", but not "Special Interest Autos". */
function isSpecials(items: Item[]): boolean {
  const words = items.filter((item) => !isNumber(item));
  return words.some((item) => is(item, "k")) && words.every((item) => is(item, "kSf+") || SPECIAL_COMPANIONS.has(item.key));
}

/** "2024-03 The AI Issue", "Vol 10 January", "Issue 57 - AI", but not "2000 AD" or "No. 1 Magazine". */
function opensWithIssue({ items, issueStart, dates, number, volume }: TextReading): boolean {
  const first = items.find((item) => !is(item, "N"));
  if (!is(first, "X") || issueStart !== first.place) return false;
  const next = items.slice(first.place).find((item) => !is(item, "X"));
  return dates.length > 0 || volume !== null || (number !== null && next !== undefined && isBoundary(next.gap));
}

/** "1920s", "The 20s", "Années 1920", "1920-1929". A decade says nothing about one issue. */
function isDecade(items: Item[]): boolean {
  const [start, end, ...others] = items.filter(isNumber);
  if (!start || start.value % 10 !== 0 || others.length > 0) return false;
  const words = items.filter((item) => !isNumber(item) && !ARTICLES.has(item.key));
  if (end) return words.length === 0 && end.value % 100 === (start.value + 9) % 100;
  return words.length > 0 && words.every((word) => DECADE_WORDS.has(word.key));
}

/** Whether a folder holds words that say neither when nor what kind. */
function hasOtherWords({ items, nameFound }: TextReading): boolean {
  const words = items.filter((item) => !isNumber(item) && !is(item, "XNkf+j"));
  // "Full Run 1984" holds the issues of a magazine, "RUN 1984" is one.
  const mayBeCollection = nameFound || words.length > 1;
  const sorts = (item: Item | undefined) => item !== undefined && SORTING_WORDS.has(item.key);
  return words.some((item, index) => {
    if (sorts(item) || (mayBeCollection && COLLECTION_WORDS.has(item.key))) return false;
    return !SORTING_HELPERS.has(item.key) || !sorts(words[index + 1]);
  });
}

/** The text before the date or the number, when it can name a magazine. */
function leadOf({ source, items, issueStart }: TextReading): string | null {
  if (issueStart <= 0 || items.slice(0, issueStart).every((item) => PART_WORDS.has(item.key))) return null;
  const lead = source.slice(0, items[issueStart]!.start);
  // "Linux-Magazine-280-2024-03" writes dashes for spaces.
  const isSlug = !/[\s_]/.test(source) && /\p{L}-\p{L}/u.test(source);
  const name = tidy(isSlug ? lead.replace(/-/g, " ") : lead, source);
  return hasLetterOrDigit(name) ? name : null;
}

/** The nearest folder above the file that names a magazine, or null. */
function findMagazine(folders: readonly string[], file: string): Magazine | null {
  let region: string | null = null;
  const named = (name: string): Magazine => {
    const isComplete = region === null || foldWord(name).endsWith(` ${foldWord(region)}`);
    return magazineOf(isComplete ? name : `${name} ${region}`);
  };
  for (let index = folders.length - 1; index >= 0; index--) {
    const folder = readFolder(folders[index]!);
    if (folder.role === "container") return null;
    if (folder.role === "region") region ??= tidy(folders[index]!);
    if (folder.role === "year" && isNameAndNotYear(folders, file, folder.year)) return named(String(folder.year));
    if (folder.role !== "name" || repeatsParent(folders, index, file)) continue;
    if (folder.year === null) return named(folder.name);
    const withoutYear = trimEdges(folder.name.slice(0, folder.name.lastIndexOf(String(folder.year))));
    return named(isYearOfIssue(folders, file, folder.name, withoutYear, folder.year) ? withoutYear : folder.name);
  }
  return null;
}

/** "Retro Gamer/Retro Gamer 255/", "Wired/Wired 2024 Complete Collection/": the folder holds issues of the folder above it. */
function repeatsParent(folders: readonly string[], index: number, file: string): boolean {
  const parent = index > 0 ? readFolder(folders[index - 1]!) : null;
  if (parent?.role !== "name") return false;
  const reading = readText(folders[index]!, { names: magazineOf(parent.name).names, seriesIsKnown: true });
  const own = reading.items.filter((item) => !is(item, "N"));
  if (!is(reading.items[0], "N") || own.length === 0 || (!isDecade(own) && hasOtherWords(reading))) return false;
  // "Vogue/Vogue Collections/Vogue Collections 2024-03" is another magazine.
  return !COLLECTION_WORDS.has(own[0]!.key) || !wordsIn(itemsOf(file)).startsWith(wordsIn(reading.items));
}

const wordsIn = (items: Item[]): string => items.flatMap((item) => (isNumber(item) ? [] : item.key)).join("");

/** "1843/1843 - March 2017": a folder that looks like a year, but the file repeats it and names another one. */
function isNameAndNotYear(folders: readonly string[], file: string, year: number): boolean {
  if (itemsOf(file)[0]?.value !== year) return false;
  const { date, twoWay } = readIssue(folders, file, magazineOf(String(year)));
  const dates = [date, ...Object.values(twoWay?.readings ?? {}).map((fields) => fields.date)];
  return dates.some((found) => found && found.precision !== "year" && !found.date.startsWith(String(year)));
}

/** Whether the 2024 of "The Economist 2024" is the year of the file below it, or part of a name such as "Total Film 2000". */
function isYearOfIssue(folders: readonly string[], file: string, name: string, withoutYear: string, year: number): boolean {
  const { date, twoWay, reading } = readIssue(folders, file, magazineOf(withoutYear));
  const isInYear = (day: string | null | undefined) => day?.startsWith(String(year)) ?? false;
  const holdsWholeName = reading.items.some((item) => item.value === year && is(reading.items[item.place - 1], "N"));
  // "Wired 2024/Wired #3": the file leaves the year out of the name.
  if (reading.nameFound && !holdsWholeName && (date === null || isInYear(date.date))) return true;
  const dates = [date, ...Object.values(twoWay?.readings ?? {}).map((fields) => fields.date)];
  if (!dates.some((found) => found && found.precision !== "year" && (isInYear(found.date) || isInYear(found.endDate)))) return false;
  // "Total Film 2000/Total Film 2000 12" is number 12, not December 2000.
  const whole = readText(file, { names: magazineOf(name).names.slice(0, 1), seriesIsKnown: true });
  return !(whole.nameFound && holdsWholeName && whole.loose !== null && whole.dates.length === 0 && whole.open === null);
}

// ---------------------------------------------------------------------------------------------------------------------
// The file and its folders together
// ---------------------------------------------------------------------------------------------------------------------

/** What the folders say about the issues in them. The nearest folder wins. */
type Context = Numbers & { year: number | null; date: DatePart | null; open: DatePart | null; special: boolean; texts: string[] };

function readContext(folders: readonly string[], names: readonly string[]): Context {
  const context: Context = { number: null, numberEnd: null, volume: null, year: null, date: null, open: null, special: false, texts: [] };
  for (const folder of folders) {
    const reading = readText(folder, { names, seriesIsKnown: names.length > 0 });
    const own = reading.items.filter((item) => !is(item, "N"));
    if (isSpecials(own)) context.special = true;
    else if (own.length === 0 || isDecade(own) || (hasOtherWords(reading) && !opensWithIssue(reading))) continue;
    else if (reading.issueStart >= 0 || reading.hasUnread) context.texts.push(tidy(reading.source.slice(own[0]!.start)));
    readFolderDate(reading, context);
    if (reading.volume !== null) context.volume = reading.volume;
    if (reading.number !== null && reading.loose === null) [context.number, context.numberEnd] = [reading.number, reading.numberEnd];
  }
  return context;
}

function readFolderDate(reading: TextReading, context: Context): void {
  const date = chooseDate(reading);
  if (date !== null) {
    // A folder "1928-29" holds two years, not issue 29.
    if (date.kind === "beside" && isNextYear(date)) return;
    context.date = date;
    context.year = yearOf(date) ?? context.year;
  } else if (reading.year !== null && !reading.yearIsUnclear) {
    if (context.year !== reading.year) context.date = context.open && withYear(context.open, reading.year);
    context.year = reading.year;
  } else if (reading.open !== null) {
    if (context.year === null) context.open = reading.open;
    else context.date = withYear(reading.open, context.year);
  } else if (context.year !== null && isBareNumber(reading)) {
    // A number below a year is a month, and below a month a day: `2026/11/26`.
    const token = reading.items[0]!.text;
    if (context.date === null) context.date = { kind: "beside", shape: "YYYY-NN", year: context.year, token };
    else context.date = dayBelow(context.date, token) ?? context.date;
  }
}

const isBareNumber = ({ items }: TextReading): boolean => items.length === 1 && /^\d{1,2}$/.test(items[0]!.text);

function dayBelow(month: DatePart, day: string): DatePart | null {
  const point = pointOf(month);
  if (point === null || point.day !== null || !isRealDay(point.year!, point.month, Number(day))) return null;
  return spanOf({ ...point, day: Number(day) });
}

/** The 24 of "2023-24" may be issue 24 or the next year. */
const isNextYear = ({ token, year }: { token: string; year: number }): boolean => Number(token) > 12 && Number(token) === (year + 1) % 100;

/** The one date a name gives. Two that disagree give none. */
function chooseDate({ dates, open }: TextReading): DatePart | null {
  if (dates.length === 0) return null;
  if (dates.length === 1) return open === null ? dates[0]!.part : withMonth(dates[0]!.part, open);
  // Beside another date, "16.03.2024" is as certain as a date in words.
  const parts = dates.map(({ part }) => (part.kind === "pair" ? (certainDay(part) ?? part) : part));
  const spans = parts.filter((part) => part.kind === "span");
  const exact = spans.find((part) => part.from.day !== null) ?? spans[0];
  const isSettled = exact ? parts.every((part) => agrees(part, exact)) : parts.every((part) => part.kind !== "unclear" && sameDate(part, parts[0]!));
  return isSettled ? (exact ?? parts[0]!) : { kind: "unclear" };
}

/** "2024-03 March" says its month twice. Another month leaves the number open. */
function withMonth(part: DatePart, open: DatePart): DatePart {
  if (part.kind !== "beside" || open.kind !== "span" || open.to !== null || open.label !== null) return part;
  return Number(part.token) === open.from.month ? (withYear(open, part.year) ?? part) : { kind: "unclear" };
}

function certainDay(part: PairPart): SpanPart | null {
  if (part.shape === "YYYY-NN-NN" && part.second <= 12) return null;
  const days = daysOfPair(part);
  return days.length === 1 ? spanOf(days[0]!) : null;
}

/** Whether another date in the name can mean the same issue as the chosen one. */
function agrees(part: DatePart, { from }: SpanPart): boolean {
  if (part.kind === "beside") return part.year === from.year;
  if (part.kind === "pair") return daysOfPair(part).some((day) => day.month === from.month && day.year === from.year);
  if (part.kind !== "span") return true;
  return part.from.year === from.year && part.from.month === from.month && (part.from.day === null || part.from.day === from.day);
}

type Issue = IssueNameFields & { twoWay: IssueNameTwoWay | null; reading: TextReading; context: Context };

function readIssue(folders: readonly string[], file: string, magazine: Magazine | null): Issue {
  const context = readContext(folders, magazine?.names ?? []);
  const reading = readText(file, { names: magazine?.names, seriesIsKnown: magazine !== null, folderVolume: context.volume });
  const { date, number } = settleDate(reading, context);
  const special = reading.special || context.special;
  const season = date?.kind === "span" ? date.label : reading.open?.kind === "span" ? reading.open.label : null;
  const numbers: BaseFields = {
    number: number ?? context.number,
    numberEnd: number === null ? context.numberEnd : reading.numberEnd,
    volume: reading.volume ?? context.volume,
    isVolumeAlone: reading.volume !== null && context.volume === null && number === null && context.number === null,
    label: special ? specialLabel(reading, season, magazine === null ? reading.issueStart : 0) : season,
    special,
  };
  return { ...fieldsOf(date, numbers), reading, context };
}

/** Brings the file's date and the folders' together. The number comes back without what turned out to be a part of the date. */
function settleDate(reading: TextReading, context: Context): { date: DatePart | null; number: string | null } {
  const { number, loose } = reading;
  const own = chooseDate(reading);
  if (own !== null) return reconcile(own, reading, context.date);
  if (reading.open !== null) {
    const year = reading.year ?? context.year;
    return { date: year === null ? null : withYear(reading.open, year), number };
  }
  if (reading.year !== null) {
    if (context.year !== null && context.year !== reading.year) return { date: null, number };
    if (context.date !== null) return { date: context.date, number };
    if (context.open !== null) return { date: withYear(context.open, reading.year), number };
    return { date: reading.yearIsUnclear ? null : { kind: "year", year: reading.year }, number };
  }
  const isShort = loose !== null && loose.length <= 2;
  if (context.date !== null) {
    const isMonthOnly = pointOf(context.date)?.day === null;
    if (!isMonthOnly || !isShort || Number(loose) > 31) return { date: context.date, number };
    // Below a month, a number is a day or an issue. Only a file that is nothing but two digits is surely a day.
    const isDay = isBareNumber(reading) && loose.length === 2;
    return { date: (isDay && dayBelow(context.date, loose)) || context.date, number: null };
  }
  if (context.year === null) return { date: null, number };
  if (isShort) return { date: { kind: "beside", shape: "YYYY/NN", year: context.year, token: loose }, number: null };
  return { date: reading.hasUnread ? null : { kind: "year", year: context.year }, number };
}

/** Lets a certain date in the name or its folders settle a part that can be read two ways. */
function reconcile(own: DatePart, reading: TextReading, folder: DatePart | null): { date: DatePart; number: string | null } {
  const { number } = reading;
  if (own.kind === "span" && number === null) {
    // "c't 11-2024 (May 2024)": the 11 can only be the number.
    const beside = reading.dates.map(({ part }) => part).find((part) => part.kind === "beside" && Number(part.token) !== own.from.month);
    return { date: own, number: beside?.kind === "beside" ? plain(beside.token) : null };
  }
  if (folder?.kind !== "span" || folder.from.year !== yearOf(own)) return { date: own, number };
  if (own.kind === "beside") {
    if (Number(own.token) === folder.from.month) return { date: folder, number };
    return number === null ? { date: folder, number: plain(own.token) } : { date: own, number };
  }
  if (own.kind === "pair" && (own.shape === "NN-NN-YYYY" || folder.from.day !== null)) {
    const days = daysOfPair(own).filter((day) => day.month === folder.from.month && (folder.from.day === null || folder.from.day === day.day));
    if (days.length === 1) return { date: spanOf(days[0]!), number };
  }
  return { date: own, number };
}

// ---------------------------------------------------------------------------------------------------------------------
// Names that can be read two ways
// ---------------------------------------------------------------------------------------------------------------------

type Readings = IssueNameTwoWay["readings"];
type TwoWayFields = IssueNameFields & { twoWay: IssueNameTwoWay | null };
/**
 * `isVolumeAlone`: the file prints a volume and no number, as Nintendo Power does with its "Vol. 285". Without a month
 * or day nothing else tells the issues apart, so it is the number there.
 */
type BaseFields = Omit<IssueNameFields, "date"> & { isVolumeAlone: boolean };

/** The usual meaning of a shape, for a name without an answer. The other shapes have none. */
const USUAL_ANSWERS: IssueNaming = { "YYYY-NN": "month", "YYYY-NN-NN": "day" };

const yearDate = (year: number): IssueDate => ({ date: isoDay(year, 1, 1), precision: "year", endDate: null });

function fieldsOf(part: DatePart | null, { isVolumeAlone, ...base }: BaseFields): TwoWayFields {
  const printed = isVolumeAlone ? { ...base, number: base.volume, volume: null } : base;
  const withDate = (date: IssueDate | null): TwoWayFields => ({ date, ...printed, twoWay: null });
  switch (part?.kind) {
    case "span":
      return { date: issueDateOf(part), ...base, twoWay: null };
    case "year":
      return withDate(yearDate(part.year));
    case "double":
      return { ...withDate(yearDate(part.year)), ...(base.number === null && { ...base, number: part.first, numberEnd: part.second }) };
    case "beside":
      return twoWayFields(part, readBeside(part, base)) ?? withDate(null);
    case "pair":
      return twoWayFields(part, readPair(part, base)) ?? withDate(null);
    default:
      return withDate(null);
  }
}

function readBeside({ year, token }: BesidePart, base: Omit<IssueNameFields, "date">): Readings {
  const month = Number(token);
  const readings: Readings = {};
  if (isMonth(month)) readings.month = { date: { date: isoDay(year, month, 1), precision: "month", endDate: null }, ...base };
  // A number elsewhere in the name leaves only the month.
  if (base.number === null) readings.issue = { date: yearDate(year), ...base, number: plain(token) };
  return readings;
}

function readPair(part: PairPart, base: Omit<IssueNameFields, "date">): Readings {
  const { shape, year, first, second } = part;
  const fields = (date: IssueDate): IssueNameFields => ({ date, ...base });
  const day = (month: number, date: number) => fields({ date: isoDay(year, month, date), precision: "day", endDate: null });
  if (shape === "NN-NN-YYYY") {
    return {
      ...(isRealDay(year, second, first) && { "day-first": day(second, first) }),
      ...(isRealDay(year, first, second) && { "month-first": day(first, second) }),
    };
  }
  // 1923-07-08 can be July and August, 1924-05-07 May to July and 1923-12-01 December and January.
  const monthsLater = (second - first + 12) % 12;
  if (second > 12 || monthsLater < 1 || monthsLater > 2) return { day: day(first, second) };
  const endDate = isoDay(second < first ? year + 1 : year, second, 1);
  return { day: day(first, second), months: fields({ date: isoDay(year, first, 1), precision: "month", endDate }) };
}

function twoWayFields({ shape, token, year }: BesidePart | PairPart, readings: Readings): TwoWayFields | null {
  const answers = Object.keys(readings) as IssueNameAnswer[];
  const [first, second] = answers.map((answer) => readings[answer]!);
  if (!first) return null;
  // 03-03-2024 is one date whichever number is the month.
  if (second && first.date!.date === second.date!.date && first.date!.precision === second.date!.precision) return { ...first, twoWay: null };
  const usual = USUAL_ANSWERS[shape] ?? null;
  const only = shape === "YYYY-NN" && isNextYear({ token, year }) ? null : answers[0]!;
  return follow({ shape, token, readings, applied: null }, second ? usual : only);
}

/** The fields of one answer. Without an answer, only what both readings share. */
function follow(twoWay: IssueNameTwoWay, answer: IssueNameAnswer | null): IssueNameFields & { twoWay: IssueNameTwoWay } {
  const chosen = answer === null ? undefined : twoWay.readings[answer];
  if (chosen) return { ...chosen, twoWay: { ...twoWay, applied: answer } };
  const [first, second] = Object.values(twoWay.readings) as [IssueNameFields, IssueNameFields | undefined];
  const shared = (field: "number" | "numberEnd" | "volume") => (first[field] === second?.[field] ? first[field] : null);
  const numbers = { number: shared("number"), numberEnd: shared("numberEnd"), volume: shared("volume") };
  return { date: null, ...numbers, label: first.label, special: first.special, twoWay: { ...twoWay, applied: null } };
}

/** Only one answer fits the numbers, so the name proves it. */
const isProof = (twoWay: IssueNameTwoWay): boolean => twoWay.applied !== null && Object.keys(twoWay.readings).length === 1;

function answerOf(naming: IssueNaming | undefined, shape: IssueNameShape): IssueNameAnswer | null {
  const answer = naming?.[shape];
  return answer && ISSUE_SHAPE_ANSWERS[shape].includes(answer) ? answer : null;
}

// ---------------------------------------------------------------------------------------------------------------------
// Labels and titles
// ---------------------------------------------------------------------------------------------------------------------

/** What is printed on a special besides the magazine's name, the date and the number, with the season first: "Fall Quarterly". */
function specialLabel({ source, items }: TextReading, season: string | null, start: number): string | null {
  const words = items.slice(Math.max(start, 0)).filter((item) => !is(item, "XNYCcua"));
  while (is(words[0], "f+")) words.shift();
  while (is(words.at(-1), "f+")) words.pop();
  const code = items.find((item) => item.key === "sp" && is(item, "X") && isGlued(items[item.place + 1]));
  const printed = words.some((item) => !isNumber(item)) ? joinWords(words, /\s/.test(source)) : null;
  const label = [season, printed].filter(Boolean).join(" ") || (code ? code.text + items[code.place + 1]!.text : "");
  return label.slice(0, ISSUE_LABEL_MAX_LENGTH).trim() || null;
}

/** The words as they were written. The dashes of "Special-Annual-1992" are spaces, "Hors-série" keeps its own. */
function joinWords(words: Item[], keepsDashes: boolean): string {
  const separators: Partial<Record<Gap, string>> = { "": "", " - ": " - ", "&": " & " };
  const text = words.map((item, index) => {
    const before = words[index - 1];
    if (!before) return item.text;
    const isNext = item.place === before.place + 1;
    const separator = isTight(item.gap) && (keepsDashes || isSpecialPair(before, item)) ? item.gap : separators[item.gap];
    return ((isNext ? separator : undefined) ?? " ") + item.text;
  });
  return trimEdges(text.join(""));
}

function titleOf(seriesName: string | null, isFromFile: boolean, { reading, context }: Issue): string {
  const stem = tidy(reading.source);
  const isOnlyName = reading.items.every((item) => is(item, "N"));
  const saysNothing = isOnlyName || reading.items.every((item) => PLAIN_FILE_WORDS.has(item.key));
  if (isFromFile || (reading.nameFound && !isOnlyName)) return shortTitle(stem);
  const hasYear = reading.dates.length > 0 || reading.year !== null;
  const parts = [seriesName, ...(hasYear ? [] : context.texts), saysNothing ? null : stem];
  return shortTitle(parts.filter(Boolean).join(" ")) || shortTitle(stem) || "Untitled";
}

const shortTitle = (title: string): string => title.slice(0, MAX_NAME_LENGTH).trim();

// ---------------------------------------------------------------------------------------------------------------------
// Public functions
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Reads one issue from its path below the library root. Nothing is guessed: a name that can be read two ways follows
 * the usual meaning of its shape or stays without a date, and `twoWay` holds both readings.
 */
export function readIssuePath(path: string, options: { seriesName?: string | null; naming?: IssueNaming } = {}): IssueNameReading {
  const segments = path.split("/").filter((segment) => segment.trim() !== "");
  const file = cleanFile(segments.pop() ?? "");
  const folders = segments.slice(-MAX_FOLDERS).map(cleanFolder);
  const magazine = options.seriesName?.trim() ? magazineOf(options.seriesName) : findMagazine(folders, file);
  const issue = readIssue(folders, file, magazine);
  const seriesName = magazine?.name ?? leadOf(issue.reading);
  const { date, number, numberEnd, volume, label, special, twoWay } = issue;
  const title = titleOf(seriesName, magazine === null && seriesName !== null, issue);
  const reading = { date, number, numberEnd, volume, label, special, seriesName, title, twoWay };
  const answer = twoWay && answerOf(options.naming, twoWay.shape);
  return answer ? applyIssueNaming(reading, [{ shape: twoWay.shape, count: 1, answer, by: "person" }]) : reading;
}

/** Issue numbers by the year they stand beside. */
type YearNumbers = Map<number, Set<number>>;

/** The names of one shape. `numbers` are all that can be an issue's, `proven` those that can be nothing else. */
type SeenNames = { count: number; proofs: Set<IssueNameAnswer>; numbers: YearNumbers; proven: YearNumbers };

function addNumber(years: YearNumbers, { date, number }: IssueNameFields): void {
  const year = Number(date!.date.slice(0, 4));
  years.set(year, (years.get(year) ?? new Set()).add(Number(number)));
}

/** Whether names like "2024-13" speak for the others. One alone may be odd, unless it goes on from a 12 of its year. */
function provesIssues({ numbers, proven }: SeenNames): boolean {
  const issues = [...proven].flatMap(([year, own]) => [...own].map((number) => ({ year, number })));
  return issues.length > 1 || issues.some(({ year, number }) => numbers.get(year)!.has(number - 1));
}

/**
 * "2023-1" to "2023-4" and again "2024-1" to "2024-4" are as likely the numbers of a quarterly as four months. The first
 * and the last year may be cut short.
 */
function countsAnewEachYear(numbers: YearNumbers): boolean {
  const years = [...numbers.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, own]) => ({ first: Math.min(...own), last: Math.max(...own), count: own.size }));
  const end = Math.max(...years.map((year) => year.last));
  if (end < 2 || end > 6) return false;
  const whole = years.filter((year) => year.first === 1 && year.count === end);
  const cutShort = [years[0]!, years.at(-1)!].filter(
    (year) => !whole.includes(year) && (year.first === 1 || year.last === end) && year.count === year.last - year.first + 1,
  );
  return whole.length >= 2 && whole.length + cutShort.length === years.length;
}

/**
 * Settles every two-number shape of one magazine from all its names: a person's answer first, then proof in other
 * names, then the usual meaning. A null answer leaves the question to a person.
 */
export function settleIssueShapes(readings: Iterable<IssueNameReading>, naming: IssueNaming = {}): IssueShapeDecision[] {
  const seen = new Map<IssueNameShape, SeenNames>();
  for (const { twoWay } of readings) {
    if (!twoWay) continue;
    const entry = seen.get(twoWay.shape) ?? { count: 0, proofs: new Set(), numbers: new Map(), proven: new Map() };
    seen.set(twoWay.shape, entry);
    const { issue } = twoWay.readings;
    if (issue) addNumber(entry.numbers, issue);
    if (Object.keys(twoWay.readings).length === 2) entry.count++;
    else if (issue && isProof(twoWay)) addNumber(entry.proven, issue);
    else if (isProof(twoWay)) entry.proofs.add(twoWay.applied!);
  }
  return ISSUE_NAME_SHAPES.flatMap((shape): IssueShapeDecision[] => {
    const entry = seen.get(shape);
    if (!entry) return [];
    const { count, proofs, numbers } = entry;
    if (provesIssues(entry)) proofs.add("issue");
    const given = answerOf(naming, shape);
    if (given) return [{ shape, count, answer: given, by: "person" }];
    // Only names like "2023-24", or a single "2024-26", which neither ask nor prove anything.
    if (count === 0 && proofs.size === 0) return [];
    const [proof, otherProof] = proofs;
    if (proof && !otherProof) return [{ shape, count, answer: proof, by: "names" }];
    // Beside names like 1923-09, the 08 of 1923-07-08 is as likely a second month as a day.
    const hasSecondMonths = shape === "YYYY-NN-NN" && seen.has("YYYY-NN");
    const isOpenShape = otherProof !== undefined || hasSecondMonths || (shape === "YYYY-NN" && countsAnewEachYear(numbers));
    const usual = isOpenShape ? undefined : USUAL_ANSWERS[shape];
    return [usual ? { shape, count, answer: usual, by: "usual" } : { shape, count, answer: null, by: null }];
  });
}

/** The reading with its fields following what was decided for its shape. A name that fits only one answer keeps it. */
export function applyIssueNaming(reading: IssueNameReading, decisions: readonly IssueShapeDecision[]): IssueNameReading {
  const { twoWay } = reading;
  const decision = twoWay && decisions.find((candidate) => candidate.shape === twoWay.shape);
  return !decision || isProof(twoWay) ? reading : { ...reading, ...follow(twoWay, decision.answer) };
}

/**
 * Reads a date a person typed: "Jul 1928", "07/1928", "8-14 Nov 2025". Null for anything that is not surely one date,
 * and for a season or quarter, whose name belongs in the label.
 */
export function parseIssueDate(text: string): IssueDate | null {
  const source = text.trim().normalize("NFC");
  if (source === "" || source.length > MAX_TYPED_LENGTH) return null;
  const items = itemsOf(source, true);
  // Alone with a year, "set 1928" can only be a month.
  for (const item of items) if (is(item, "m")) item.mark = "M";
  const [date, ...others] = findDates(items, { isTyped: true });
  const left = items.filter((item) => !is(item, "X+"));
  if (!date) return left.length === 1 && is(left[0], "Y") && items.length === 1 ? yearDate(left[0].value!) : null;
  if (others.length > 0 || left.length > 0) return null;
  const { part } = date;
  if (part.kind === "span") return part.label === null ? issueDateOf(part) : null;
  if (part.kind === "beside" && isMonth(Number(part.token))) return issueDateOf(spanOf({ year: part.year, month: Number(part.token), day: null }));
  if (part.kind !== "pair") return null;
  const dates = daysOfPair(part).map((day) => issueDateOf(spanOf(day))!);
  return dates.every((day) => day.date === dates[0]!.date) ? dates[0]! : null;
}

const DECIMAL = String.raw`\d{1,20}(?:\.\d{1,18})?`;
const TYPED_NUMBER = new RegExp(String.raw`^(?:([^\d\s]{1,12})\s?)?(${DECIMAL})(?:\s?[\p{Pd}/&]\s?(${DECIMAL}))?$`, "u");

/** Reads an issue number a person typed: "57", "7-8", "No. 57", "#7". */
export function parseIssueNumber(text: string): { number: string; numberEnd: string | null } | null {
  const [, marker, first, second] = TYPED_NUMBER.exec(text.slice(0, MAX_TYPED_LENGTH).trim()) ?? [];
  if (first === undefined || (marker !== undefined && !ISSUE_MARKERS.has(foldWord(marker.replace(/\.$/, ""))))) return null;
  const number = plain(first);
  const numberEnd = second === undefined ? null : plain(second);
  if (!isValidSeriesIndex(number)) return null;
  return numberEnd === null || (isValidSeriesIndex(numberEnd) && Number(numberEnd) > Number(number)) ? { number, numberEnd } : null;
}
