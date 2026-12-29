import { SQL, sql } from 'drizzle-orm';

/**
 * The letter a value is filed under on a jump rail. Leading punctuation is skipped exactly as
 * `bookorbit_natural_key_v1` skips it, so `"Hello"` and `¿Quién?` file under H and Q where they
 * sort; a rail that disagreed with the order would put the jump targets off by whole buckets.
 */
export function letterJumpBucketExpr(column: SQL, natural = true): SQL {
  const folded = sql`btrim(public.bookorbit_unaccent(COALESCE(${column}, '')))`;
  const original = sql`btrim(COALESCE(${column}, ''))`;
  const leadingFolded = natural ? sql`regexp_replace(${folded}, '^[^[:alnum:]]+', '')` : folded;
  const leadingOriginal = natural ? sql`regexp_replace(${original}, '^[^[:alnum:]]+', '')` : original;
  return sql`
    CASE
      WHEN btrim(COALESCE(${column}, '')) = '' THEN NULL
      WHEN upper(substr(${leadingFolded}, 1, 1)) ~ '^[A-Z]$'
        THEN upper(substr(${leadingFolded}, 1, 1))
      WHEN upper(substr(${leadingOriginal}, 1, 1)) ~ '^[[:alpha:]]$'
        THEN upper(substr(${leadingOriginal}, 1, 1))
      ELSE '#'
    END`;
}
