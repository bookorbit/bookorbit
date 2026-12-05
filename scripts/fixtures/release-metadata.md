# Release metadata preview

This fixture uses the real local Vue frontend, Nest API, Newznab adapter, URL vetting, scoring,
and response projection. It serves only synthetic release metadata for the public-domain work
Pride and Prejudice. It contains no book files and makes no live indexer requests.

Use the already bootstrapped local development database with current schema, no enabled indexers,
and automatic request searching/grabbing off. The script refuses remote databases, production
mode, occupied fixture ports, and enabled sources. It never runs migrations or disables an existing
source. It creates a temporary local superuser, request, and source. Its encryption key exists only
in the child API process; the existing servers and environment file remain unchanged.

From the repository root, using the existing installed dependencies:

```sh
pnpm --filter @bookorbit/types build
pnpm --filter @bookorbit/plugin-api build
pnpm --filter server exec nest build --config nest-cli.dev.json
node scripts/fixtures/release-metadata.mjs
```

The script prints temporary login credentials and the picker URL on port 6265. Sign in there,
then open that URL. The parallel API uses port 6264; the synthetic source uses port 6275. Existing
development servers on 6262/6263 can stay running. The API watches compiled server files, so keep
the normal development compiler running if editing backend source during the preview.

The six rows exercise:

- Rich bibliography with a valid formatted ISBN-13, series, file count, download count, cover and safe source page.
- Bibliographic title and ASIN, with no release author.
- Author-only metadata with a long author name.
- A legacy response with no optional bibliographic fields or source page.
- A long release title and author list, plus a cover.
- An invalid ISBN checksum and a credential-bearing page link that the backend must drop.

Use Details (also with Enter or Space) for bibliography, additional release metadata and aligned
score explanations. Files is a separate inspection control. The synthetic rows are Usenet releases:
the existing inspection correctly explains that their final files are unavailable until download
and post-processing. Do not send them. No download client or actual book files are supplied.

Check desktop (1440 x 1000) and mobile (390 x 844), light and dark themes. Open Details on the rich,
legacy and long-title rows. Long titles and author names are fully revealed when Details opens.
The legacy row must not borrow the requested author. The ASIN and invalid ISBN must be labeled
Source identifier. The credential-bearing source page must remain absent. Source links open the
loopback details page with no referrer.

Two rows have test covers; four have none. `release-metadata-api.cjs` enriches only the isolated
preview API's built-in adapter responses with the existing optional cover fields. It reads the
repository's existing PWA icon as deliberately synthetic artwork, through the real request cover
proxy and lightbox. It does not patch installed plugins, change contracts or add generated media.
The other adapter parsing, URL vetting, scoring and response projection run normally.

Stop with Ctrl+C, or send SIGTERM to the parent fixture process if it was started in the background.
This stops both child servers and removes the temporary user, its request, and the fixture source.
Avoid force-killing the process because that skips cleanup. The original 6262/6263 servers stay running.
