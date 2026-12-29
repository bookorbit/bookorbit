import type { SeriesIndex } from "./series-index";

/**
 * What a series is: a set of books, or a magazine or newspaper whose books are issues. Issues are
 * ordered by date; a magazine and a book series may share a name. Sent by servers with `magazines`.
 */
export const SERIES_KINDS = ["books", "periodical"] as const;
export type SeriesKind = (typeof SERIES_KINDS)[number];

export const PUBLISHED_DATE_PRECISIONS = ["day", "month", "year"] as const;
export type PublishedDatePrecision = (typeof PUBLISHED_DATE_PRECISIONS)[number];

export const ISSUE_LABEL_MAX_LENGTH = 200;

/** The date an issue covers. A double issue has an end: July-August is July 1 to August 1 at month precision. */
export type IssueDate = {
  /** First day covered, `YYYY-MM-DD`. A month is its first day, a year its January 1. */
  date: string;
  precision: PublishedDatePrecision;
  /** The last day covered at day precision, or the first day of the last month at month precision. Never set for a year. */
  endDate: string | null;
};

/** What an issue is called and where it sits in its magazine. */
export type BookIssue = {
  /** Null for an issue without a date, which lists under "No date". */
  date: string | null;
  precision: PublishedDatePrecision | null;
  endDate: string | null;
  number: SeriesIndex | null;
  /** The second number of a double issue: 8 for "7-8". */
  numberEnd: SeriesIndex | null;
  volume: SeriesIndex | null;
  /** The name on the cover when it is not just the date, such as "Fall Quarterly". Text from the file or a person, never translated. */
  label: string | null;
  special: boolean;
};

/** Year groups and the issue-date filter: a year, or the issues without a date. */
export type IssueYear = number | "none";

/**
 * Two-number name shapes that can be read two ways. One answer per magazine settles every name of a
 * shape, and new files of the magazine follow it. `YYYY/NN` is a number below a year folder.
 */
export const ISSUE_NAME_SHAPES = ["NN-YYYY", "YYYY-NN", "YYYY/NN", "NN-NN-YYYY", "YYYY-NN-NN"] as const;
export type IssueNameShape = (typeof ISSUE_NAME_SHAPES)[number];

/**
 * How the unclear number of a shape is meant. `month` or `issue` for one number beside a year;
 * `day-first` or `month-first` for `NN-NN-YYYY`; `day` or `months` for `YYYY-NN-NN`, where `months`
 * is a double issue (July-August).
 */
export const ISSUE_NAME_ANSWERS = ["month", "issue", "day-first", "month-first", "day", "months"] as const;
export type IssueNameAnswer = (typeof ISSUE_NAME_ANSWERS)[number];

/** The two answers each shape allows, the likelier one first. */
export const ISSUE_SHAPE_ANSWERS: Record<IssueNameShape, readonly [IssueNameAnswer, IssueNameAnswer]> = {
  "NN-YYYY": ["month", "issue"],
  "YYYY-NN": ["month", "issue"],
  "YYYY/NN": ["month", "issue"],
  "NN-NN-YYYY": ["day-first", "month-first"],
  "YYYY-NN-NN": ["day", "months"],
};

/** Answers a person gave for one magazine. */
export type IssueNaming = Partial<Record<IssueNameShape, IssueNameAnswer>>;

/** The parts of an issue a file name gives. */
export type IssueNameFields = {
  date: IssueDate | null;
  /** A plain decimal as the series number stores it. */
  number: SeriesIndex | null;
  numberEnd: SeriesIndex | null;
  volume: SeriesIndex | null;
  label: string | null;
  special: boolean;
};

export type IssueNameReading = IssueNameFields & {
  /** The magazine's name, from the folder or from the text before the date. Null when the path names none. */
  seriesName: string | null;
  /** A readable title for the issue. Never empty. */
  title: string;
  /** Set when the name can be read two ways. The fields above then follow the answer, or the shape's default. */
  twoWay: IssueNameTwoWay | null;
};

export type IssueNameTwoWay = {
  shape: IssueNameShape;
  /** The number, or numbers, in question as written: "07", or "07-08". */
  token: string;
  /** Both readings. One is null when the numbers rule it out, such as a month 13. */
  readings: Partial<Record<IssueNameAnswer, IssueNameFields>>;
  /** What the fields on the reading follow; null when they were left empty because nothing settles the shape. */
  applied: IssueNameAnswer | null;
};

/** How the names of a magazine settle a shape. */
export type IssueShapeDecision = {
  shape: IssueNameShape;
  /** Names of this shape that can be read both ways. */
  count: number;
  /** The answer to read them by, or null when a person has to say. */
  answer: IssueNameAnswer | null;
  /** `person` for a stored answer, `names` when the other names prove it, `usual` when the shape has one usual meaning. Null while open. */
  by: "person" | "names" | "usual" | null;
};
