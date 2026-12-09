# @bookorbit/obsidian-sync

Export BookOrbit highlights and annotations into an Obsidian vault as
Dataview-friendly Markdown. Runs on demand or on a schedule (cron, systemd
timer); a single-file build means the scheduler only needs `node`.

- Exports the annotation hub (paginated `/annotations`) as one Markdown note
  per book, plus a highlights index. Stale generated notes are pruned each run
  after checking `/books/:id` and `/books/:id/annotations`. No server or
  schema changes.
- Writes YAML frontmatter (`bookorbit-generated`, `book-id`, `highlight-count`,
  `note-count`, `aliases`, etc.), so exported highlight notes are queryable in
  Obsidian and Dataview.
- Reuses a login session across runs via the native refresh-token flow, so an
  hourly schedule keeps a single auth session instead of logging in each time.
  An API key can be used instead, with no session at all.

## Generated notes

Inside the vault output folder (default `BookOrbit`):

```
BookOrbit/
├── Highlights.md                index of annotated books
└── Highlights/<book>-<bookId>.md  one note per book (with aliases)
```

## Usage

```bash
pnpm --filter @bookorbit/obsidian-sync build     # bundle dist/sync.mjs
```

Configure via `.env` (see `.env.example`):

```ini
BOOKORBIT_URL=http://192.168.1.10:3000
# Either a login (refresh-token reuse) or an API key from Settings > You > API keys
BOOKORBIT_USERNAME=you
BOOKORBIT_PASSWORD=secret
# BOOKORBIT_API_KEY=bok_...
OBSIDIAN_VAULT_PATH=/path/to/your/vault
OBSIDIAN_OUTPUT_DIR=BookOrbit
```

> Note: Password login does not support accounts with 2FA enabled or OIDC-only
> sign-in. Those accounts must authenticate with an API key (`BOOKORBIT_API_KEY`
> or `--api-key`).

Run:

```bash
pnpm --filter @bookorbit/obsidian-sync run sync
```

Flags: `--api-key=<key>`, `--url=<url>`, `--username=<u>`, `--password=<p>`,
`--vault=<dir>`, `--out=<dir>`, `--session-file=<path>`, `--quiet`, `--help`.

Without an API key, the first run logs in once and persists the session
(`.bookorbit-session.json`, mode 0600). Later runs reuse the refresh token, so
the Sessions list in BookOrbit keeps one entry. Delete the session file to force
a fresh login. An API key skips the login and session file entirely.

### Scheduling

`bin/bookorbit-sync.sh` is a cron-ready wrapper: it sources `.env`, runs the
bundled script with `--quiet`, guards against overlapping runs, appends a
timestamped trace to `logs/bookorbit-sync.log`, and exits nonzero on failure.

```cron
0 * * * * /path/to/repo/packages/obsidian-sync/bin/bookorbit-sync.sh
```

The script must run on the machine that has the vault; it reaches BookOrbit
over HTTP and writes into the vault folder directly.

## Development

```bash
pnpm --filter @bookorbit/obsidian-sync typecheck
pnpm --filter @bookorbit/obsidian-sync test
pnpm --filter @bookorbit/obsidian-sync run sample   # preview notes with synthetic data
```

Requires Node 24 or later (matching the repository).

License: AGPL-3.0-only. Copyright (C) 2026 Dukko.
