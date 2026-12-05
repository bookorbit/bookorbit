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

The five rows exercise:

- Rich bibliography with a valid formatted ISBN-13 and a safe source page.
- Bibliographic title and ASIN, with no release author.
- Author-only metadata with a long author name.
- A legacy response with no optional bibliographic fields or source page.
- An invalid ISBN checksum and a credential-bearing page link that the backend must drop.

Open the score button with Enter or Space to see bibliography and score explanations. The file
eye remains a separate inspection control. Check desktop and mobile widths, open the local
View source link, and confirm missing metadata stays absent rather than borrowing request data.
The synthetic Newznab feed does not supply covers; cover and lightbox behavior is covered by the
existing component/service tests.

Stop with Ctrl+C. This stops both child servers and removes the temporary user, its request,
and the fixture source. Avoid force-killing the process because that skips cleanup.
