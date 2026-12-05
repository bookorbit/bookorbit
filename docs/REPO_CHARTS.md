# Repository Charts

BookOrbit renders its README charts in the repository instead of depending on
external chart or badge services.

## Storage

The `generated-charts` branch contains the generated files:

- `star-history.json`: validated daily aggregate star counts and source metadata
- `growth.svg`: the self-contained growth chart, GitHub stars over time with the container pull counter
- `translation-progress.svg`: the self-contained Crowdin translation chart
- `commit-activity.svg`: the self-contained commit activity chart
- `container-pulls.json`: validated daily snapshots of the container pull count

The branch holds a single parentless commit. Each refresh replaces it with a
force-push (guarded by `--force-with-lease`), so daily runs do not accumulate
history and no automated commits reach `main`. The chart data itself is not
lost: `star-history.json` and `container-pulls.json` on the branch tip carry
the full daily series and are restored at the start of every run.

The bootstrap snapshot at `scripts/growth/bootstrap.json` contains the
initial exact aggregate history. It is used only when no published series
exists. Raw stargazer records and GitHub usernames are never stored, and the
commit activity chart reads commit times only, never names or emails.

## Shared look

All three charts are drawn by small generators that share `scripts/chart-kit`:
the night-sky theme, the header, the star, planet and orbit art, text and number
formatting, and the monotone curve. A chart is a standalone SVG with no scripts,
no animation and no remote references, so it renders the same inside a README
image on any theme.

The sky is deliberately sparse. Stars are placed from a seeded generator, so a
chart is reproducible, and they keep clear of every label, which the kit finds
by reading the text it is about to draw. Gold is reserved for "now": the live end
of a line, the next milestone, or a language that still needs help.

## Refresh behavior

The `Repo Charts` workflow runs daily and can also be dispatched manually. It
restores the published series, regenerates every chart, and publishes the
changed files in one branch commit. Nothing is pushed when all files are
byte-identical to the published copies.

Each generator runs independently. If one fails, the others still publish and
the failed chart keeps its previously published copy, while the workflow run is
marked as failed.

### Growth

One card shows the GitHub stars and the container pulls, because both answer how
widely BookOrbit is used, and it keeps the README to a single chart. The chart is
the stars over time, with the pull counter docked underneath.

**Stars.** The generator obtains the current repository star count, replaces any
existing point for the current UTC date, and renders the SVG. The card leads with
the total, the gain over the last 30 and 7 days, and the best single day.
Round-number milestones are marked on the curve, and release dates appear as
ticks on the axis, read from the releases API (drafts and prereleases are
skipped). If that lookup fails the chart is drawn without ticks rather than left
stale.

A milestone is a height on the axis, so its sparkle is placed where the drawn
curve reaches that height, not by a straight line between two points, which the
smooth curve does not follow. Where the stored series skips days, the generator
does not pretend to know what happened in the gap: a gain across a gap is never
credited to a single day, and a milestone reached inside one is dated from the
same curve and marked with a `~`. Bright background stars stay out of the plot
because their spikes would read as milestones.

The built-in workflow token is sufficient for daily snapshots. An optional
`STAR_HISTORY_TOKEN` repository secret belonging to a collaborator enables
exact-history refreshes from GitHub's timestamped stargazer endpoint. Exact
refreshes replace the aggregate curve and correct any drift from previous
snapshots. If the endpoint is unavailable, the workflow retains the stored
history and falls back to the current count.

The generator refuses malformed series, data for a different repository,
future points, invalid API responses, and exact histories beyond GitHub's
pagination limit.

**Container pulls.** GitHub has no API for container download counts. The total
is read from the public service that backs the README badge, and it is the one
part of the card that depends on it. The counter shows the total, the next round
number at the total's own magnitude, and how far along the way it is.

A pace cannot be reconstructed after the fact, so it comes from daily snapshots
in `container-pulls.json` and appears only once the history can support it. On
the first run the track is labelled with its two ends. After a week the labels
give the pulls per minute, hour, day or week (whichever keeps the figure above
one) and how many days the next milestone is away at the 7 day pace. A pace is
never measured against a base snapshot more than two days stale.

The star refresh is required, but an outage of the pull count service does not
stop the card. The stored count stays on screen with an `as of` date (or the
dock says it is unavailable when no history exists), the run is still marked
failed so the outage is noticed, and the stored history is never rewritten by a
failed run. Today's pull snapshot is also kept when the star refresh fails, since
a missed day cannot be recovered later.

A published pull history that cannot be restored stops the run. Starting a new
series in its place would silently destroy history that cannot be rebuilt.

### Translation progress

The translation generator reads public Crowdin project statistics and renders
every language the project exposes, so no code change is needed when a language
is added. English is the source language: its string count is read, but it is
neither drawn nor averaged.

Languages are grouped by how close they are to done: complete at 99% or more,
almost there at 80% or more, in progress above 0%, and needs translators at 0%.
The groups fall into two columns, and the split is chosen to make the columns as
close in height as possible, so the card grows by one row per language rather
than changing layout. Names that would collide with the progress bar are
truncated, and a long list of languages waiting for translators wraps onto more
lines. The average is the mean of the shown percentages.

Each language carries a round flag, drawn as vector shapes from
[circle-flags](https://github.com/HatScripts/circle-flags) (MIT) so it renders
the same everywhere; emoji flags are not used because Windows has none. Flags
are mapped from exact Crowdin language ids in `scripts/crowdin-stats/flags.mjs`.
A regional variant such as `pt-PT` is never given another country's flag, and a
language with no entry gets a neutral globe, so a new language needs no code
change to appear. Add a line to `LANGUAGE_FLAGS` to give it a flag.

### Commit activity

The commit activity generator reads `git log` for the default branch, so the
workflow checks out full history. It asks git only for author timestamps, counts
commits per UTC day across the last 53 whole weeks, and draws one dot per day.
Brightness is relative to the project's own rhythm: quantiles of its active days,
so a quiet project and a busy one both use the full range.

## Local commands

Run the focused test suites:

```bash
pnpm run test:charts
```

Generate the growth chart from the stored series and the current counts. This
appends today's snapshot to the pull series file, so point `--pulls` at a scratch
copy when experimenting:

```bash
GITHUB_TOKEN=... node scripts/growth/generate.mjs \
  --repo bookorbit/bookorbit \
  --stars star-history.json \
  --pulls container-pulls.json \
  --bootstrap scripts/growth/bootstrap.json \
  --out growth.svg
```

Set `STAR_HISTORY_TOKEN` as well to attempt a complete exact-history refresh.

Generate the translation chart from live Crowdin statistics:

```bash
node scripts/crowdin-stats/generate.mjs --out translation-progress.svg
```

Generate the commit activity chart from the current checkout:

```bash
node scripts/commit-activity/generate.mjs --out commit-activity.svg
```
