import { isBoundary, isGlued, is, isJoined, isMonth, isNumber, isRealDay, isTight, plain, type Gap, type Item } from "./issue-name-items";
import { ARTICLES, DOUBTFUL_MONTHS, DOUBTFUL_SEASONS, MONTHS, QUARTERLY_WORDS, SEASONS, SPECIAL_COMPANIONS, WEEKDAYS } from "./issue-name-words";
import type { IssueDate } from "./periodical";

/** A day or a month. The year is null until a folder supplies it. */
type Point = { year: number | null; month: number; day: number | null };

/** What a name says about the date of its issue. */
export type DatePart =
  | { kind: "span"; from: Point; to: Point | null; label: string | null }
  | { kind: "week"; week: number }
  /** One number beside a year: a month or an issue number. */
  | { kind: "beside"; shape: "NN-YYYY" | "YYYY-NN" | "YYYY/NN"; year: number; token: string }
  /** Two numbers beside a year. */
  | { kind: "pair"; shape: "NN-NN-YYYY" | "YYYY-NN-NN"; year: number; first: number; second: number; token: string }
  /** "07-08 2024": a double number and its year. */
  | { kind: "double"; year: number; first: string; second: string }
  | { kind: "year"; year: number }
  /** Numbers that look like a date and are none, or two years. They stop a guess from the rest of the name. */
  | { kind: "unclear" };

export type SpanPart = Extract<DatePart, { kind: "span" }>;
export type BesidePart = Extract<DatePart, { kind: "beside" }>;
export type PairPart = Extract<DatePart, { kind: "pair" }>;

/** A date part and the places of the items it was read from, both included. */
export type Found = { first: number; last: number; part: DatePart };

const UNCLEAR: DatePart = { kind: "unclear" };

const pad = (value: number): string => String(value).padStart(2, "0");
export const isoDay = (year: number, month: number, day: number): string => `${year}-${pad(month)}-${pad(day)}`;

const at = (month: number, day: number | null = null): Point => ({ year: null, month, day });
/** Compares points; the steps between them are not days. */
const order = (point: Point): number => (point.year ?? 0) * 372 + point.month * 31 + (point.day ?? 0);
/** A leap year stands in for an unknown year, so 29 February waits for the real one. */
const isReal = ({ year, month, day }: Point): boolean => isMonth(month) && (day === null || isRealDay(year ?? 2000, month, day));

export const spanOf = (from: Point): SpanPart => ({ kind: "span", from, to: null, label: null });

/**
 * One or two ends and one written year. Across New Year the year belongs to the end it is written beside: "Dec-Jan 1924"
 * is December 1923 to January 1924.
 */
function span(from: Point, to: Point | null, year: number | null, yearIsAt: "start" | "end" = "end", label: string | null = null): SpanPart | null {
  const start = { ...from, year };
  if (to === null || order({ ...to, year }) === order(start)) return isReal(start) ? { kind: "span", from: start, to: null, label } : null;
  const end = { ...to, year };
  if (order(end) < order(start)) {
    if (start.month < 10 || end.month > 3) return null;
    if (year !== null && yearIsAt === "end") start.year = year - 1;
    if (year !== null && yearIsAt === "start") end.year = year + 1;
  }
  return isReal(start) && isReal(end) ? { kind: "span", from: start, to: end, label } : null;
}

function mondayOf(week: number, year: number | null): DatePart | null {
  if (week < 1 || week > 53) return null;
  if (year === null) return { kind: "week", week };
  // Week 1 holds 4 January, and a week belongs to the year of its Thursday.
  const weekday = (new Date(Date.UTC(year, 0, 4)).getUTCDay() + 6) % 7;
  const dayOfWeek = (offset: number) => new Date(Date.UTC(year, 0, 4 - weekday + (week - 1) * 7 + offset));
  if (dayOfWeek(3).getUTCFullYear() !== year) return UNCLEAR;
  const monday = dayOfWeek(0);
  return spanOf({ year: monday.getUTCFullYear(), month: monday.getUTCMonth() + 1, day: monday.getUTCDate() });
}

export function isOpen(part: DatePart): boolean {
  return part.kind === "week" || (part.kind === "span" && part.from.year === null);
}

/** An open part with the year that a folder, or another place in the name, gives. */
export function withYear(part: DatePart, year: number): DatePart | null {
  if (part.kind === "week") return mondayOf(part.week, year);
  if (part.kind !== "span" || part.from.year !== null) return part;
  const { from, to, label } = part;
  // "Dec-Jan" below 1923: nothing says which side of New Year that is.
  if (to !== null && order(to) < order(from)) return label === null ? null : span(from, to, year, "start", label);
  // "Apr05" below 2005 is as likely April 2005 as 5 April. The month holds either way.
  return span(to === null && from.day === year % 100 ? at(from.month) : from, to, year, "end", label);
}

export const yearOf = (part: DatePart): number | null => ("year" in part ? part.year : part.kind === "span" ? part.from.year : null);

/** The single day or month a part stands for in its usual meaning, or null. */
export function pointOf(part: DatePart): Point | null {
  if (part.kind === "span") return part.to === null && part.label === null && part.from.year !== null ? part.from : null;
  if (part.kind === "pair" && part.shape === "YYYY-NN-NN") return { year: part.year, month: part.first, day: part.second };
  const month = part.kind === "beside" && part.shape === "YYYY-NN" ? Number(part.token) : 0;
  return part.kind === "beside" && isMonth(month) ? { year: part.year, month, day: null } : null;
}

/** The days that two numbers beside a year can be. */
export function daysOfPair({ shape, year, first, second }: PairPart): Point[] {
  const [monthFirst, dayFirst] = [
    { year, month: first, day: second },
    { year, month: second, day: first },
  ];
  return (shape === "YYYY-NN-NN" ? [monthFirst] : [dayFirst, monthFirst]).filter(isReal);
}

export function sameDate(a: DatePart, b: DatePart): boolean {
  const [first, second] = [pointOf(a), pointOf(b)];
  return first !== null && second !== null ? order(first) === order(second) : JSON.stringify(a) === JSON.stringify(b);
}

export function issueDateOf({ from, to }: SpanPart): IssueDate | null {
  if (from.year === null) return null;
  return {
    date: isoDay(from.year, from.month, from.day ?? 1),
    precision: from.day === null ? "month" : "day",
    endDate: to === null || to.year === null ? null : isoDay(to.year, to.month, to.day ?? 1),
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Reading what a pattern matched
// ---------------------------------------------------------------------------------------------------------------------

/** The items one pattern matched, and their numbers in the order they were written. */
type Picked = {
  items: Item[];
  days: number[];
  months: number[];
  year: number | null;
  before: Item | undefined;
  after: Item | undefined;
} & DateOptions;
type Reader = (picked: Picked) => DatePart | null;

const firstMonth: Reader = ({ days, year }) => span(at(days[0]!), null, year);

const acrossMonths: Reader = ({ days, months, year }) => span(at(months[0]!, days[0]), at(months[1]!, days[1]), year);

const daysOfMonth: Reader = ({ days, months, year }) =>
  days[0]! < days.at(-1)! ? span(at(months[0]!, days[0]), at(months[0]!, days.at(-1)), year) : null;

/** "N.1554 - 15 21 Marzo 2024". Where nothing else is the issue's number, the 15 is. */
const twoDaysOfMonth: Reader = (picked) => (picked.numberIsKnown && picked.items[1]!.gap === " " ? daysOfMonth(picked) : null);

/** "2024-01+02" and "2024年1・2月号". */
const twoNumberedMonths: Reader = ({ days, year }) =>
  isMonth(days[0]!) && isMonth(days[1]!) && days[0]! < days[1]! ? span(at(days[0]!), at(days[1]!), year, "start") : null;

const oneDay: Reader = ({ items, days, months, year, before, isTyped }) => {
  const [day, month] = [days[0]!, months[0]!];
  const leads = items[0]!.value === day;
  // "34.02 March 2026" holds a volume and a number, not the 2nd of March.
  if (leads && isNumber(before) && !is(before, "XN") && isJoined(items[0]!.gap)) return null;
  if (isTyped) return span(at(month, day), null, year);
  // "03 March" is as often a sorting number as a day, and 31 April is no day. The month holds either way.
  const isSorting = leads && day === month && (before === undefined || year === null);
  return span(at(month, isSorting || !isReal({ year, month, day }) ? null : day), null, year);
};

/** "2024 16 March". In "2024-03 March" the month is written twice, and in "2024-12 March" the 12 stays unexplained. */
const oneDayAfterYear: Reader = ({ items, days, months, year }) => {
  const [day, month] = [days[0]!, months[0]!];
  if (day === month) return span(at(month), null, year);
  return items[1]!.gap === items.at(-1)!.gap ? span(at(month, day), null, year) : null;
};

const monthRange: Reader = ({ items, months, year }) => {
  const length = (months.at(-1)! - months[0]! + 12) % 12;
  const doubtful = items.filter((item) => item.mark === "m");
  if (doubtful.length > 0 && length > 2) return null;
  // "Time Out - December 2024": a name that ends in a word for October.
  if (doubtful.length === 1 && items.some((item) => item.gap === " - ")) return null;
  return span(at(months[0]!), at(months.at(-1)!), year, items[0]!.mark === "Y" ? "start" : "end");
};

const oneMonth: Reader = ({ items, months, year, before, after }) => {
  const [other, gap] = items[0]!.mark === "Y" ? [after, after?.gap] : [before, items[0]!.gap];
  // "1843 March 2017": two years and one month.
  if (is(other, "Y") && other.value !== year && gap !== undefined && !isBoundary(gap)) return null;
  // "April 64 2006": the year follows, so 64 is the issue's number.
  if (is(items.at(-1), "z") && is(after, "Y") && !isBoundary(after.gap)) return null;
  return span(at(months[0]!), null, year);
};

const sortedMonth: Reader = ({ days, months }) => (days[0] === months[0] ? span(at(months[0]!), null, null) : null);

const season: Reader = ({ items }) => {
  const seasons = items.filter((item) => item.mark === "S");
  const years = items.filter((item) => is(item, "YDz")).map((item) => item.value!);
  const [first, last = null] = seasons.map((item) => at(SEASONS.get(item.key) ?? DOUBTFUL_SEASONS.get(item.key)!));
  const label = seasons.map((item, index) => (index > 0 ? (isTight(item.gap) ? item.gap : " - ") : "") + item.text).join("");
  const [year = null, nextYear] = years;
  if (year === null || nextYear === undefined) return span(first!, last, year, "start", label);
  if (nextYear % 100 !== (year + 1) % 100) return null;
  // "Winter 2023-24" is filed under January 2024, the other seasons under the first year.
  return span(first!, last, last === null && first!.month === 1 ? year + 1 : year, "start", label);
};

const quarter: Reader = ({ items, year }) => {
  const letter = items.findIndex((item) => item.mark === "q");
  const digit = [items[letter + 1], items[letter - 1]].find((item) => isNumber(item) && item.text.length === 1 && item.value! <= 4);
  if (!digit || !isGlued(digit.place > items[letter]!.place ? digit : items[letter])) return null;
  return span(at(digit.value! * 3 - 2), null, year, "end", `Q${digit.value}`);
};

const isoWeek: Reader = ({ items, before }) => {
  const index = items.findIndex((item) => is(item, "Kw"));
  if (is(items[index], "w") && !isGlued(items[index + 1])) return null;
  // "The Week 12" is a magazine and its number.
  if (index === 0 && before !== undefined && ARTICLES.has(before.key) && !isBoundary(items[0]!.gap)) return null;
  return mondayOf(items[index + 1]!.value!, items.find((item) => item.mark === "Y")?.value ?? null);
};

const compactDate: Reader = ({ items }) => {
  const { text } = items[0]!;
  const year = Number(text.slice(0, 4));
  if (text.length === 6) return { kind: "beside", shape: "YYYY-NN", year, token: text.slice(4) };
  return spanOf({ year, month: Number(text.slice(4, 6)), day: Number(text.slice(6)) });
};

/** The text of neighbouring numbers as it was written, such as "07-08". */
const written = (first: Item, second: Item): string => `${first.text}${second.gap.trim() || " "}${second.text}`;

const yearThenTwo: Reader = ({ items }) => {
  const [{ value: year }, first, second] = items as [Item, Item, Item];
  if (first.gap !== second.gap) return isTight(second.gap) ? UNCLEAR : null;
  if (!isRealDay(year!, first.value!, second.value!)) return UNCLEAR;
  return { kind: "pair", shape: "YYYY-NN-NN", year: year!, first: first.value!, second: second.value!, token: written(first, second) };
};

/** "2024_12_16-03-2024": the 16 belongs to two dates, so neither is sure. */
const twoDatesInOne: Reader = ({ items }) => {
  const [start, month, day, otherMonth, end] = items as [Item, Item, Item, Item, Item];
  if (month.gap !== day.gap || otherMonth.gap !== end.gap || !isRealDay(start.value!, month.value!, day.value!)) return null;
  const isSameDay = end.value === start.value && otherMonth.value === month.value;
  return !isSameDay && isRealDay(end.value!, otherMonth.value!, day.value!) ? UNCLEAR : null;
};

const twoThenYear: Reader = ({ items }) => {
  const [first, second, { value: year, gap }] = items as [Item, Item, Item];
  if (second.gap === gap) {
    const part: PairPart = {
      kind: "pair",
      shape: "NN-NN-YYYY",
      year: year!,
      first: first.value!,
      second: second.value!,
      token: written(first, second),
    };
    return daysOfPair(part).length > 0 ? part : UNCLEAR;
  }
  if (!isJoined(second.gap)) return null;
  return isDouble(first, second) ? { kind: "double", year: year!, first: plain(first.text), second: plain(second.text) } : UNCLEAR;
};

/** "7-8" is a double issue; "10-01" and "3-16" are something else. */
export function isDouble(first: Item, second: Item): boolean {
  return (isTight(second.gap) || second.gap === "&") && second.value! > first.value! && second.value! - first.value! <= 3;
}

const oneBesideYear: Reader = ({ items, year, before, after }) => {
  const leads = items[0]!.mark === "Y";
  const number = items[leads ? 1 : 0]!;
  // "05-2024-03" and "1.5-2024" hold more than a year and one number. The 28 of "28-2024-03" can only be the issue's.
  if (isNumber(before) && !is(before, "XNY") && (!leads || before.value! <= 12) && isJoined(items[0]!.gap)) return UNCLEAR;
  // "Total Film 2000 03-2024": the number belongs to the year after it.
  if (leads && !isJoined(number.gap) && is(after, "Y") && isJoined(after.gap)) return null;
  // "Wired 2024 10 Best Phones": a number that belongs to the words after it. A date that opens the name stays one.
  if (leads && !isJoined(number.gap) && before !== undefined && is(after, "_") && after.value === null && !isBoundary(after.gap)) return null;
  return { kind: "beside", shape: leads ? "YYYY-NN" : "NN-YYYY", year: year!, token: number.text };
};

// ---------------------------------------------------------------------------------------------------------------------
// Patterns, written over the marks of a name
// ---------------------------------------------------------------------------------------------------------------------

/** How a gap shows among the marks. Spaces, dots and commas do not. */
const GAP_MARKS: Record<Gap, string> = { "": "", " ": "", ".": "", "-": "-", "/": "-", " - ": "=", "&": "&", "|": "|" };

const DAY = "[Do]";
const MONTH = "[Mm]";
const TO = "[-=&+]";
const OF = "-?f?";
const YEAR = "[Yza]";
const COUNT = "[Ddz]";
const DAYS = `${DAY}(?:${TO}${DAY}){1,3}`;
const MONTHS_IN_A_ROW = `M(?:${TO}?M){1,11}`;
const SEASON = `S(?:${TO}S)?`;
const SEASON_YEAR = "Y(?:-[DzY])?";

type DatePattern = {
  marks: RegExp;
  /** The pattern can match only where one of these marks is. */
  needs: string;
  read: Reader;
};

const RARE_MARKS = ["Mm", "S", "q", "Kw", "g", "Cc", "Y"];
const pattern = (marks: string, read: Reader): DatePattern => ({
  marks: new RegExp(marks, "g"),
  needs: RARE_MARKS.find((needs) => [...needs].some((mark) => marks.includes(mark))) ?? marks,
  read,
});

/** Tried in this order; what one pattern read is out of reach for the next. */
const DATE_PATTERNS: readonly DatePattern[] = [
  // 2024年3月16日, 2024年1・2月号, 2024年3月号, 3月号 2024
  pattern(`Yj${DAY}g${DAY}h`, ({ days, year }) => span(at(days[0]!, days[1]), null, year)),
  pattern(`Yj${DAY}[-&]${DAY}gi?`, twoNumberedMonths),
  pattern(`Yj${DAY}gi?`, firstMonth),
  pattern(`${DAY}gi?[-=|]?Y`, firstMonth),
  // 31 May-06 June 2025, May 31-June 6, 2025
  pattern(`${DAY}${OF}${MONTH}${TO}${DAY}${OF}${MONTH}${OF}${YEAR}`, acrossMonths),
  pattern(`M${DAY}${TO}M${DAY}-?${YEAR}`, acrossMonths),
  // 8-14 Nov 2025, May 11 & 18, 2026, 2025 Nov 8-14
  pattern(`${DAYS}${OF}${MONTH}${OF}${YEAR}`, daysOfMonth),
  pattern(`M-?${DAYS}-?${YEAR}`, daysOfMonth),
  pattern(`Y-?M-?${DAYS}`, daysOfMonth),
  // 15 21 March 2024
  pattern(`${DAY}${DAY}${OF}${MONTH}${OF}${YEAR}`, twoDaysOfMonth),
  // 16 de marzo de 2024, March 16, 2024, 2024 March 16, 2024 16 March
  pattern(`${DAY}${OF}${MONTH}${OF}${YEAR}`, oneDay),
  pattern(`M-?${DAY}-?${YEAR}`, oneDay),
  pattern(`Y-?M-?${DAY}`, oneDay),
  pattern(`Y-?${DAY}${OF}M`, oneDayAfterYear),
  // Jul-Aug 2024, lip-sie 2024, 2019-Jul-Aug-Sep, 2024-01+02
  pattern(`${MONTHS_IN_A_ROW}(?:[-=|]?f?Y|-?[za])`, monthRange),
  pattern(`${MONTH}${TO}${MONTH}${OF}${YEAR}`, monthRange),
  pattern(`Y[-=|]?${MONTHS_IN_A_ROW}`, monthRange),
  pattern(`Y-?${DAY}&${DAY}`, twoNumberedMonths),
  // March 2024, Oct87, 2024 - March
  pattern("M[-=|]?f?Y", oneMonth),
  pattern("M-?[za]", oneMonth),
  pattern("Y[-=|]?f?M", oneMonth),
  // Winter 2023-24, 2021-Fall, Q1 2024, 2024-W12, Week 12 2024
  pattern(`${SEASON}[-=|]?f?${SEASON_YEAR}`, season),
  pattern(`${SEASON_YEAR}[-=]?${SEASON}`, season),
  pattern("(?:qD|Dq)[-=|]?Y", quarter),
  pattern("Y[-=]?(?:qD|Dq)", quarter),
  pattern("[Kw][Dz][-=|]?f?Y", isoWeek),
  pattern("Y[-=]?[Kw][Dz]", isoWeek),
  // 20240316, 202403, 2024-03-16, 16-03-2024, 2024-03, 03-2024, 2023-2024
  pattern("[Cc]", compactDate),
  pattern(`Y-?${COUNT}-?${COUNT}-?${COUNT}-?Y`, twoDatesInOne),
  pattern(`Y-?${COUNT}-?${COUNT}`, yearThenTwo),
  pattern(`${COUNT}-?${COUNT}-?Y`, twoThenYear),
  pattern(`Y[-=|]?${COUNT}`, oneBesideYear),
  pattern(`${COUNT}[-=|]?Y`, oneBesideYear),
  pattern("Y[-=]Y", () => UNCLEAR),
  // The same without a year, which a folder may hold
  pattern(`${DAY}${OF}M${TO}${DAY}${OF}M`, acrossMonths),
  pattern(`M${DAY}${TO}M${DAY}`, acrossMonths),
  pattern(`${DAYS}${OF}M`, daysOfMonth),
  pattern(`M-?${DAYS}`, daysOfMonth),
  pattern(`${DAY}${OF}M`, oneDay),
  pattern(`M-?${DAY}`, oneDay),
  pattern(`${DAY}=M`, sortedMonth),
  pattern(MONTHS_IN_A_ROW, monthRange),
  pattern("M", oneMonth),
  pattern(`${DAY}gi?`, firstMonth),
  pattern(SEASON, season),
  pattern("qD", quarter),
  pattern("K[Dz]", isoWeek),
];

/** The marks of a name as one string, with the gaps that matter, and the place each character stands for. */
function markLine(items: Item[]): { text: string; places: number[] } {
  let text = "";
  const places: number[] = [];
  for (const item of items) {
    const gap = item.place > 0 ? GAP_MARKS[item.gap] : "";
    if (gap) places.push(-1);
    places.push(item.place);
    text += gap + item.mark;
  }
  return { text, places };
}

function pick(items: Item[], first: number, last: number, options: DateOptions): Picked {
  const matched = items.slice(first, last + 1);
  const value = (matched.find((item) => item.mark === "Y") ?? matched.find((item) => is(item, "za")))?.value ?? null;
  return {
    items: matched,
    days: matched.filter((item) => is(item, "Do")).map((item) => item.value!),
    months: matched.filter((item) => is(item, "Mm")).map((item) => MONTHS.get(item.key) ?? DOUBTFUL_MONTHS.get(item.key)!),
    year: value === null || value >= 100 ? value : value + (value >= 30 ? 1900 : 2000),
    before: items[first - 1],
    after: items[last + 1],
    ...options,
  };
}

type DateOptions = {
  /** The words before a date may be the magazine's name. */
  mayFollowName?: boolean;
  /** A person wrote the text as a date, so nothing in it is a sorting number. */
  isTyped?: boolean;
  /** A word or sign in the name announces the issue's number. */
  numberIsKnown?: boolean;
};

/**
 * Reads every date in a name and marks its items. A part without a year is kept only where it stands by itself, not
 * inside a sentence.
 */
export function findDates(items: Item[], options: DateOptions = {}): Found[] {
  const found: Found[] = [];
  const line = markLine(items);
  const present = new Set(line.text);
  for (const { marks, needs, read } of DATE_PATTERNS) {
    if (!present.has(needs[0]!) && !present.has(needs[1] ?? "")) continue;
    marks.lastIndex = 0;
    for (let match = marks.exec(line.text); match !== null; match = marks.exec(line.text)) {
      const places = line.places.slice(match.index, match.index + match[0].length).filter((place) => place >= 0);
      const [first, last] = [places[0]!, places.at(-1)!];
      let part = read(pick(items, first, last, options));
      if (part !== null && isOpen(part)) {
        const year = yearNear(items, first, last);
        if (year !== null) {
          part = withYear(part, year.value!);
          places.push(year.place);
        } else if (!standsAlone(items, first, last, options.mayFollowName ?? false)) {
          part = null;
        }
      }
      if (part === null) {
        marks.lastIndex = match.index + 1;
        continue;
      }
      for (const place of places) items[place]!.mark = part.kind === "unclear" ? "u" : "X";
      line.text = markLine(items).text;
      found.push({ first, last, part });
    }
  }
  const inOrder = found.sort((a, b) => a.first - b.first).map((date) => withWeekday(items, date));
  return joinRanges(items, inOrder);
}

/** "Summer Special 2024", "July No 3 1928": the year with only numbers and special keywords between. */
function yearNear(items: Item[], first: number, last: number): Item | null {
  const isBetween = (item: Item) => is(item, "Xkzni") || QUARTERLY_WORDS.has(item.key) || SPECIAL_COMPANIONS.has(item.key);
  for (const near of [items.slice(last + 1, last + 5), items.slice(Math.max(0, first - 4), first).reverse()]) {
    const stop = near.find((item) => !isBetween(item));
    if (is(stop, "Y")) return stop;
  }
  return null;
}

/** False inside running text: "The March of Time", "Spring Collection". */
function standsAlone(items: Item[], first: number, last: number, mayFollowName: boolean): boolean {
  const [before, after] = [items[first - 1], items[last + 1]];
  const isPartOfIssue = (item: Item) => isNumber(item) || is(item, "XNki") || QUARTERLY_WORDS.has(item.key);
  const mayPrecede = (item: Item) => isPartOfIssue(item) || (mayFollowName && is(item, "_") && !ARTICLES.has(item.key));
  return (!before || isBoundary(items[first]!.gap) || mayPrecede(before)) && (!after || isBoundary(after.gap) || isPartOfIssue(after));
}

/** Takes the weekday of "[Sat, 16 Mar 2024]" into the date, but leaves the name of "The Sun 17 March 2024" alone. */
function withWeekday(items: Item[], found: Found): Found {
  const before = items[found.first - 1];
  const day = found.part.kind === "span" ? found.part.from : null;
  if (!before || !day || day.year === null || day.day === null) return found;
  if (WEEKDAYS.get(before.key) !== new Date(Date.UTC(day.year, day.month - 1, day.day)).getUTCDay()) return found;
  const isApart = before.place === 0 || isBoundary(before.gap);
  const isName = before.key.length > 3 || ARTICLES.has(items[before.place - 1]?.key ?? "");
  if (!isApart && isName) return found;
  before.mark = "X";
  return { ...found, first: before.place };
}

/** Joins "Dec 1923-Jan 1924" and "2024-12-30 - 2025-01-05" into one span. */
function joinRanges(items: Item[], found: Found[]): Found[] {
  const joined: Found[] = [];
  for (const next of found) {
    const previous = joined.at(-1);
    const between = previous ? items.slice(previous.last + 1, next.first) : [];
    const areNeighbours = between.length === 0 || (between.length === 1 && is(between[0], "+"));
    const from = previous && areNeighbours ? pointOf(previous.part) : null;
    const to = pointOf(next.part);
    if (previous && from && to && isRange(from, to)) {
      joined[joined.length - 1] = { first: previous.first, last: next.last, part: { kind: "span", from, to, label: null } };
    } else {
      joined.push(next);
    }
  }
  return joined;
}

/** At most two months of days or a year of months. */
function isRange(from: Point, to: Point): boolean {
  const distance = order(to) - order(from);
  return (from.day === null) === (to.day === null) && distance > 0 && distance <= (from.day === null ? 372 : 62);
}
