type SqlExecutor = {
  query(sql: string): Promise<unknown>;
};

export async function installPostgresExtensions(executor: SqlExecutor): Promise<void> {
  await executor.query(`
    CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
    CREATE EXTENSION IF NOT EXISTS "pg_trgm";
    CREATE EXTENSION IF NOT EXISTS "unaccent";
    CREATE EXTENSION IF NOT EXISTS "vector";

    CREATE OR REPLACE FUNCTION public.bookorbit_unaccent(value text)
    RETURNS text
    LANGUAGE sql
    IMMUTABLE
    PARALLEL SAFE
    STRICT
    AS $function$ SELECT public.unaccent('public.unaccent', value) $function$;

    CREATE OR REPLACE FUNCTION public.bookorbit_natural_key_v1(value text)
    RETURNS text
    LANGUAGE sql
    IMMUTABLE
    PARALLEL SAFE
    STRICT
    AS $function$
      SELECT left(
        COALESCE(string_agg(CASE WHEN r.m[1] ~ '^[0-9]'
          THEN lpad(length(ltrim(r.m[1], '0'))::text, 4, '0') || ltrim(r.m[1], '0')
          ELSE r.m[1] END, '' ORDER BY r.ord), '')
        || chr(1)
        || COALESCE(string_agg(CASE WHEN r.m[1] ~ '^[0-9]'
          THEN lpad(length(r.m[1])::text, 4, '0') END, '' ORDER BY r.ord), ''),
        512)
      FROM regexp_matches(
        regexp_replace(lower(public.bookorbit_unaccent(value)), '^[^[:alnum:]]+', ''),
        '[0-9]+|[^0-9]+', 'g') WITH ORDINALITY AS r(m, ord)
    $function$;
  `);
}
