# PostgreSQL collation version mismatch

PostgreSQL records the version of the rules used to compare and sort text. Changing the database image can change these rules even when the PostgreSQL major version stays the same. For example, the `pgvector/pgvector:pg18` tag moved from Debian Bookworm (glibc 2.36) to Trixie (glibc 2.41). Existing indexes may then give incorrect search or sort results. A healthy container only confirms that the database accepts connections.

BookOrbit checks the current database's default collation at startup and logs a warning on a mismatch. Users with **App settings** permission also see a warning when loading the web app. The check never modifies data or blocks startup.

## Before changing the image

The bundled Compose files use `pgvector/pgvector:pg18-trixie` to keep the Debian release explicit. Existing Compose files are not updated automatically. Check the running image before replacing it.

```sh
docker compose exec -T postgres sh -c 'cat /etc/debian_version && getconf GNU_LIBC_VERSION && postgres --version'
```

- A fresh Trixie installation needs no repair. If already on Trixie, stay on it.
- If still on Bookworm with matching versions, keep `pgvector/pgvector:pg18-bookworm` until a maintenance window. Switching to Trixie can itself trigger the mismatch. Stop writers and take a verified backup **before** switching. Start only PostgreSQL with `docker compose up -d --wait postgres`, then check again.
- Changing the tag alone cannot repair a mismatch. Avoid switching back after writing data under a newer collation.

## Check the database

Run these commands from the installation's Compose directory. They target the bundled `postgres` service and its configured database. For an external database or a custom `DATABASE_URL`, have the database administrator check the actual BookOrbit database instead.

```sh
docker compose exec -T postgres sh -c 'psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' <<'SQL'
SELECT datname, datcollversion AS stored,
       pg_database_collation_actual_version(oid) AS actual
FROM pg_database WHERE datname = current_database();
SQL
```

If the versions match, skip the repair. Some locales such as `C` have no version. If either value is missing, investigate the locale and any PostgreSQL warnings before proceeding. These steps cover a confirmed default collation mismatch in the bundled BookOrbit database. Custom objects and explicitly named collations need separate review.

A cluster can also have mismatches in other databases, including `postgres` and `template1`. A stale `template1` can block new database creation. For a test restore, create an empty database from `template0` on a separate compatible instance. Have the database administrator review each affected database independently.

## Repair a confirmed mismatch

Allow downtime and free disk space for a backup and index rebuild. Run each step separately. **Stop on any error.** Keep the app stopped if a rebuild fails, preserve the backup and resolve the failure before continuing.

1. Stop BookOrbit and any other writers. Leave PostgreSQL running.

   ```sh
   docker compose stop app
   ```

2. Create a private backup and check its archive contents. Keep the backup outside the database directory. Verify that it can be restored in a separate database before proceeding.

   ```sh
   umask 077
   backup=$(mktemp ./bookorbit-before-reindex.XXXXXXXX)
   docker compose exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > "$backup"
   docker compose exec -T postgres pg_restore --list < "$backup"
   ```

3. Rebuild the indexes. The commands use the connected database name, including custom names. PostgreSQL may still print the warning at connection time.

   ```sh
   docker compose exec -T postgres sh -c 'psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' <<'SQL'
   SELECT format('REINDEX DATABASE %I', current_database()) \gexec
   SQL
   ```

4. Only after the rebuild succeeds, update the recorded version. Refreshing it alone hides the warning without rebuilding anything.

   ```sh
   docker compose exec -T postgres sh -c 'psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' <<'SQL'
   SELECT format('ALTER DATABASE %I REFRESH COLLATION VERSION', current_database()) \gexec
   SQL
   ```

5. Repeat the database check in a fresh connection. Confirm the versions match and the warning is gone. Start the app and reload the web page.

   ```sh
   docker compose up -d --wait app
   ```

See PostgreSQL's [collation version guidance](https://www.postgresql.org/docs/18/sql-altercollation.html) and [REINDEX reference](https://www.postgresql.org/docs/18/sql-reindex.html).
