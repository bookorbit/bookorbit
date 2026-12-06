/**
 * Postgres error inspection that survives the ORM wrapper.
 *
 * Drizzle wraps every failed query in a `DrizzleQueryError` and hangs the driver's error off
 * `cause`, so a predicate that only reads `error.code` silently stops matching the moment a
 * query goes through Drizzle rather than the raw pool. That failure is invisible in tests that
 * reject with a hand-built `{ code }` object, and shows up in production as a 500 where a
 * translated conflict was expected. Both shapes are checked here so neither can regress.
 */

import { DrizzleQueryError } from 'drizzle-orm';
import { DatabaseError } from 'pg';

/** Postgres `unique_violation`. */
const UNIQUE_VIOLATION = '23505';

type PostgresErrorFields = { code?: unknown; constraint?: string };

export function isUniqueViolation(error: unknown, constraints?: readonly string[]): boolean {
  if (!error || typeof error !== 'object') return false;

  const candidate = error as PostgresErrorFields & { cause?: PostgresErrorFields };
  const violation = candidate.code === UNIQUE_VIOLATION ? candidate : candidate.cause;
  if (violation?.code !== UNIQUE_VIOLATION) return false;
  return !constraints || (violation.constraint !== undefined && constraints.includes(violation.constraint));
}

/**
 * The driver's reason for a failed query, such as the constraint it violated. A
 * `DrizzleQueryError` message is only the SQL and its bound parameters, which reads as if a row
 * value were the problem; null for anything else, whose own message already says what happened.
 */
export function queryFailureReason(error: unknown): string | null {
  if (!(error instanceof DrizzleQueryError)) return null;
  return error.cause?.message || null;
}

/**
 * The SQLSTATE of a failed query, raised straight off the pool or wrapped by Drizzle. Only the
 * driver's own error type is read: Node system errors carry five-character codes such as `EPIPE`
 * and `EPERM` that would otherwise pass for SQLSTATE values.
 */
export function postgresErrorCode(error: unknown): string | null {
  const driverError = error instanceof DrizzleQueryError ? error.cause : error;
  return driverError instanceof DatabaseError ? (driverError.code ?? null) : null;
}
