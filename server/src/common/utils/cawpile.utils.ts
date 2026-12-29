import { type SQL, sql } from 'drizzle-orm';
import {
  CAWPILE_SLOTS,
  cawpileScore,
  isCawpileVariant,
  isCompleteCawpileScores,
  type CawpileRating,
  type CawpileSlot,
  type CawpileVariant,
} from '@bookorbit/types';

/** What is stored for a CAWPILE rating; the score always follows from the scores. */
export type CawpileInput = Pick<CawpileRating, 'variant' | 'scores'>;

type CawpileScoreKey = `cawpile${Uppercase<CawpileSlot>}`;

/** The CAWPILE columns of `user_book_ratings` and `reading_attempts`, by their Drizzle names. */
export type CawpileColumnValues = { cawpileVariant: CawpileVariant | null } & Record<CawpileScoreKey, number | null>;

const scoreKey = (slot: CawpileSlot) => `cawpile${slot.toUpperCase()}` as CawpileScoreKey;

/** The stored columns in slot order, as the database names them. `cawpile_score_tenths` is generated. */
const SQL_COLUMNS = ['cawpile_variant', ...CAWPILE_SLOTS.map((slot) => `cawpile_${slot}`)];

const COLUMN_KEYS: (keyof CawpileColumnValues)[] = ['cawpileVariant', ...CAWPILE_SLOTS.map(scoreKey)];

/** A table's CAWPILE columns, for a Drizzle `select`. */
export function cawpileSelection<T extends Record<keyof CawpileColumnValues, unknown>>(table: T): Pick<T, keyof CawpileColumnValues> {
  return Object.fromEntries(COLUMN_KEYS.map((key) => [key, table[key]])) as Pick<T, keyof CawpileColumnValues>;
}

/** Column values that store `input`, or clear the rating when it is null. */
export function cawpileColumns(input: CawpileInput | null): CawpileColumnValues {
  const values = { cawpileVariant: input?.variant ?? null } as CawpileColumnValues;
  for (const slot of CAWPILE_SLOTS) values[scoreKey(slot)] = input?.scores[slot] ?? null;
  return values;
}

/** The rating held by a variant and its scores keyed by slot, or null when they do not make a whole one. */
export function cawpileRating(variant: unknown, scores: Partial<Record<CawpileSlot, unknown>>): CawpileRating | null {
  if (!isCawpileVariant(variant)) return null;
  const record = Object.fromEntries(CAWPILE_SLOTS.map((slot) => [slot, scores[slot] == null ? null : Number(scores[slot])]));
  if (!isCompleteCawpileScores(record)) return null;
  return { variant, scores: record, score: cawpileScore(record) };
}

/** The rating stored in a row's CAWPILE columns, or null when it has none. */
export function cawpileFromColumns(row: Partial<CawpileColumnValues>): CawpileRating | null {
  return cawpileRating(row.cawpileVariant, Object.fromEntries(CAWPILE_SLOTS.map((slot) => [slot, row[scoreKey(slot)]])));
}

/** A row without its CAWPILE columns, so a response built by spreading a row does not carry them. */
export function withoutCawpileColumns<T extends object>(row: T): Omit<T, keyof CawpileColumnValues | 'cawpileScoreTenths'> {
  const rest = { ...row } as Record<string, unknown>;
  for (const key of [...COLUMN_KEYS, 'cawpileScoreTenths']) delete rest[key];
  return rest as Omit<T, keyof CawpileColumnValues | 'cawpileScoreTenths'>;
}

/** `column = value` for every stored CAWPILE column, for a raw `update ... set`; null clears the rating. */
export function cawpileSetSql(input: CawpileInput | null): SQL {
  const values: unknown[] = [input?.variant ?? null, ...CAWPILE_SLOTS.map((slot) => input?.scores[slot] ?? null)];
  return sql.join(
    SQL_COLUMNS.map((column, index) => sql`${sql.raw(column)} = ${values[index]}`),
    sql`, `,
  );
}

/**
 * `column = coalesce(source.column, keep.column)` for every stored CAWPILE column: the rating
 * `source` holds, else the one `keep` already holds. The columns are null together, so the two
 * ratings never mix.
 */
export function cawpileCopySql(source: string, keep: string): SQL {
  return sql.raw(SQL_COLUMNS.map((column) => `${column} = coalesce(${source}.${column}, ${keep}.${column})`).join(', '));
}

/** The stored CAWPILE columns, qualified by `alias` when given. */
export function cawpileColumnListSql(alias?: string): SQL {
  return sql.raw(SQL_COLUMNS.map((column) => (alias ? `${alias}.${column}` : column)).join(', '));
}

/** A JSON object of the variant and the seven scores by slot, or null when `alias` holds no rating. */
export function cawpileJsonSql(alias: string): SQL {
  const fields = [`'variant', ${alias}.cawpile_variant`, ...CAWPILE_SLOTS.map((slot) => `'${slot}', ${alias}.cawpile_${slot}`)];
  return sql.raw(`case when ${alias}.cawpile_variant is null then null else json_build_object(${fields.join(', ')}) end`);
}

/** The rating in a JSON object written by `cawpileJsonSql`. */
export function cawpileFromJson(value: unknown): CawpileRating | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  return cawpileRating(record.variant, record);
}
