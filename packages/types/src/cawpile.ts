import type { StaticRuleField, StaticSortField } from "./query";

/**
 * CAWPILE: seven scores from 1 to 10, averaged and halved into the 0.5-5 stars every other feature
 * reads. The slots are fixed; the variant only changes the name each slot shows. Names and every
 * other piece of copy belong to the clients.
 */
export const CAWPILE_SLOTS = ["c", "a", "w", "p", "i", "l", "e"] as const;
export type CawpileSlot = (typeof CAWPILE_SLOTS)[number];

export const CAWPILE_VARIANTS = ["fiction", "nonfiction"] as const;
export type CawpileVariant = (typeof CAWPILE_VARIANTS)[number];

export const CAWPILE_SCORE_MIN = 1;
export const CAWPILE_SCORE_MAX = 10;

/** One whole number from `CAWPILE_SCORE_MIN` to `CAWPILE_SCORE_MAX` per slot. */
export type CawpileScores = Record<CawpileSlot, number>;

export type CawpileStars = 0.5 | 1 | 1.5 | 2 | 2.5 | 3 | 3.5 | 4 | 4.5 | 5;

export interface CawpileRating {
  variant: CawpileVariant;
  scores: CawpileScores;
  /** `cawpileScore(scores)`, stored so it can be sorted and filtered on. */
  score: number;
}

export interface SaveCawpileRequest {
  variant: CawpileVariant;
  scores: CawpileScores;
}

/** The mean of the seven scores, rounded to one decimal. */
export function cawpileScore(scores: CawpileScores): number {
  let sum = 0;
  for (const slot of CAWPILE_SLOTS) sum += scores[slot];
  return Math.round((sum * 10) / CAWPILE_SLOTS.length) / 10;
}

/**
 * The stars a score from `cawpileScore` gives: the score rounded to a whole number, then halved, so
 * 9.0 gives 4.5 and 7.0 gives 3.5. No score lands on a tie, since seven whole numbers average to
 * some n/7. There is no zero-star result.
 */
export function cawpileStars(score: number): CawpileStars {
  const tenths = Math.min(Math.max(Math.round(score * 10), CAWPILE_SCORE_MIN * 10), CAWPILE_SCORE_MAX * 10);
  return (Math.floor((tenths + 5) / 10) / 2) as CawpileStars;
}

export function isCawpileVariant(value: unknown): value is CawpileVariant {
  return typeof value === "string" && (CAWPILE_VARIANTS as readonly string[]).includes(value);
}

/** All seven slots present as whole numbers in range, and no other key. */
export function isCompleteCawpileScores(value: unknown): value is CawpileScores {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (Object.keys(record).length !== CAWPILE_SLOTS.length) return false;
  return CAWPILE_SLOTS.every((slot) => {
    if (!Object.prototype.hasOwnProperty.call(record, slot)) return false;
    const score = record[slot];
    return typeof score === "number" && Number.isInteger(score) && score >= CAWPILE_SCORE_MIN && score <= CAWPILE_SCORE_MAX;
  });
}

/**
 * The rule and sort field on one slot's score. It matches both kinds: `cawpileC` is Characters for
 * fiction and Credibility for non-fiction.
 */
export const CAWPILE_SLOT_FIELDS = {
  c: "cawpileC",
  a: "cawpileA",
  w: "cawpileW",
  p: "cawpileP",
  i: "cawpileI",
  l: "cawpileL",
  e: "cawpileE",
} as const satisfies { readonly [S in CawpileSlot]: `cawpile${Uppercase<S>}` & StaticRuleField & StaticSortField };
export type CawpileSlotField = (typeof CAWPILE_SLOT_FIELDS)[CawpileSlot];

const SLOT_FIELDS: CawpileSlotField[] = CAWPILE_SLOTS.map((slot) => CAWPILE_SLOT_FIELDS[slot]);

/** Rule fields on the requesting reader's book-level rating, in picker order. */
export const CAWPILE_RULE_FIELDS = ["cawpileScore", "cawpileKind", ...SLOT_FIELDS] as const satisfies readonly StaticRuleField[];
export type CawpileRuleField = (typeof CAWPILE_RULE_FIELDS)[number];

/** Sort fields on the requesting reader's book-level rating, in picker order. There is no sort by kind. */
export const CAWPILE_SORT_FIELDS = ["cawpileScore", ...SLOT_FIELDS] as const satisfies readonly StaticSortField[];
export type CawpileSortField = (typeof CAWPILE_SORT_FIELDS)[number];

export function isCawpileRuleField(field: string): field is CawpileRuleField {
  return (CAWPILE_RULE_FIELDS as readonly string[]).includes(field);
}

export function isCawpileSortField(field: string): field is CawpileSortField {
  return (CAWPILE_SORT_FIELDS as readonly string[]).includes(field);
}

/** The slot a slot field reads, or null for any other field. */
export function cawpileSlotOfField(field: string): CawpileSlot | null {
  return CAWPILE_SLOTS.find((slot) => CAWPILE_SLOT_FIELDS[slot] === field) ?? null;
}

/** A score in whole tenths, as `cawpile_score_tenths` stores it, so 8.6 compares exactly. */
export function cawpileScoreTenths(score: number): number {
  return Math.round(score * 10);
}

/** A value a slot rule compares against: a whole number from 1 to 10. */
export function isCawpileSlotRuleValue(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= CAWPILE_SCORE_MIN && value <= CAWPILE_SCORE_MAX;
}

/** A value a score rule compares against: a number from 1 to 10 with at most one decimal place. */
export function isCawpileScoreRuleValue(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value * 10) && value >= CAWPILE_SCORE_MIN && value <= CAWPILE_SCORE_MAX;
}
