import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it, mock } from "node:test";

import { parseArguments, run } from "./generate.mjs";

const REPOSITORY = "bookorbit/bookorbit";
const IMAGE = "ghcr.io/bookorbit/bookorbit";
const TODAY = "2026-12-05";
const ENV = { GITHUB_TOKEN: "token" };
const directories = [];

beforeEach(() => {
  mock.method(console, "log", () => {});
  mock.method(console, "warn", () => {});
});

afterEach(async () => {
  mock.restoreAll();
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

async function workspace() {
  const directory = await mkdtemp(join(tmpdir(), "growth-"));
  directories.push(directory);
  return {
    stars: join(directory, "star-history.json"),
    pulls: join(directory, "container-pulls.json"),
    bootstrap: join(directory, "bootstrap.json"),
    out: join(directory, "growth.svg"),
    args: (extra = []) => [
      "--repo",
      REPOSITORY,
      "--stars",
      join(directory, "star-history.json"),
      "--pulls",
      join(directory, "container-pulls.json"),
      "--out",
      join(directory, "growth.svg"),
      ...extra,
    ],
  };
}

const starSeries = () => ({
  schemaVersion: 1,
  repository: REPOSITORY,
  updatedAt: "2026-12-04",
  lastExactFetch: "2026-12-01",
  source: "snapshot",
  points: [
    { date: "2026-11-01", stars: 6000 },
    { date: "2026-12-01", stars: 6900 },
    { date: "2026-12-04", stars: 6950 },
  ],
});

const pullSeries = () => ({
  schemaVersion: 1,
  image: IMAGE,
  updatedAt: "2026-12-03",
  points: [
    { date: "2026-12-02", pulls: 5_300_000 },
    { date: "2026-12-03", pulls: 5_310_000 },
  ],
});

const write = (path, value) => writeFile(path, typeof value === "string" ? value : JSON.stringify(value), "utf8");
const read = (path) => readFile(path, "utf8");
const exists = (path) =>
  stat(path).then(
    () => true,
    () => false,
  );

// Routes the three services the generator talks to. A route that is not given answers like a healthy service.
function services({ stars = 7000, pulls = 5_380_865 } = {}) {
  return mock.fn(async (url) => {
    const target = String(url);
    if (target.includes("ghcr-badge")) return typeof pulls === "number" ? Response.json({ downloadCountRaw: pulls, success: true }) : pulls();
    if (target.includes("/releases")) return Response.json([]);
    if (target.includes("api.github.com")) return typeof stars === "number" ? Response.json({ stargazers_count: stars }) : stars();
    throw new Error(`unexpected request to ${target}`);
  });
}

const options = (fetchImpl) => ({ env: ENV, today: TODAY, fetchImpl });

describe("arguments", () => {
  it("defaults to the repository's own files", () => {
    const defaults = parseArguments([]);
    assert.equal(defaults.starsPath, "star-history.json");
    assert.equal(defaults.pullsPath, "container-pulls.json");
    assert.equal(defaults.outputPath, "growth.svg");
  });

  it("reads every flag and rejects unknown or incomplete ones", () => {
    const parsed = parseArguments([
      "--repo",
      "a/b",
      "--package",
      "c",
      "--stars",
      "s.json",
      "--pulls",
      "p.json",
      "--bootstrap",
      "b.json",
      "--out",
      "o.svg",
    ]);
    assert.deepEqual(
      [parsed.repository, parsed.packageName, parsed.starsPath, parsed.pullsPath, parsed.bootstrapPath, parsed.outputPath],
      ["a/b", "c", "s.json", "p.json", "b.json", "o.svg"],
    );
    assert.throws(() => parseArguments(["--nope", "x"]), /Unknown argument: --nope/);
    assert.throws(() => parseArguments(["--toString", "x"]), /Unknown argument/);
    assert.throws(() => parseArguments(["--out"]), /Missing value for --out/);
  });
});

describe("a healthy run", () => {
  it("writes the card and refreshes both series", async () => {
    const files = await workspace();
    await write(files.stars, starSeries());
    await write(files.pulls, pullSeries());

    const result = await run(files.args(), options(services()));

    assert.deepEqual(result, { degraded: false });
    const svg = await read(files.out);
    assert.match(svg, />Growth</);
    assert.match(svg, />7,000</);
    assert.match(svg, />619,135 to go</, "the live count of 5,380,865 is what the milestone is measured from");
    assert.deepEqual(JSON.parse(await read(files.stars)).points.at(-1), { date: TODAY, stars: 7000 });
    const pulls = JSON.parse(await read(files.pulls));
    assert.deepEqual(pulls.points.at(-1), { date: TODAY, pulls: 5_380_865 });
    assert.equal(pulls.points.length, 3, "the earlier snapshots are kept");
  });

  it("starts from the bootstrap series and a new pull history when nothing is stored", async () => {
    const files = await workspace();
    await write(files.bootstrap, starSeries());

    const result = await run(files.args(["--bootstrap", files.bootstrap]), options(services()));

    assert.deepEqual(result, { degraded: false });
    assert.equal(JSON.parse(await read(files.pulls)).points.length, 1);
    assert.ok((await read(files.out)).includes("5M"), "a first run has no pace, so the track shows its ends");
  });

  it("rejects an invalid repository before touching any file", async () => {
    const files = await workspace();
    const fetchImpl = services();

    await assert.rejects(run(["--repo", "../x", "--out", files.out], options(fetchImpl)), /Invalid GitHub repository/);
    assert.equal(fetchImpl.mock.callCount(), 0);
    assert.equal(await exists(files.out), false);
  });
});

describe("when the pull count is unavailable", () => {
  const outage = () => new Response("down", { status: 503 });

  it("keeps the stored count, says when it was taken and flags the run", async () => {
    const files = await workspace();
    await write(files.stars, starSeries());
    await write(files.pulls, pullSeries());
    const before = await read(files.pulls);

    const result = await run(files.args(), options(services({ pulls: outage })));

    assert.deepEqual(result, { degraded: true });
    const svg = await read(files.out);
    assert.match(svg, />as of Dec 3</);
    assert.match(svg, />690,000 to go</, "the stored count of 5,310,000 is still shown");
    assert.equal(await read(files.pulls), before, "a failed run never rewrites the history");
    assert.match(String(console.warn.mock.calls.at(-1).arguments[0]), /Container pulls are unavailable.*HTTP 503/);
  });

  it("draws the card without a count when there is no history either", async () => {
    const files = await workspace();
    await write(files.stars, starSeries());

    const result = await run(files.args(), options(services({ pulls: outage })));

    assert.deepEqual(result, { degraded: true });
    assert.match(await read(files.out), />Unavailable right now</);
    assert.equal(await exists(files.pulls), false, "nothing is invented");
  });

  it("leaves a history it cannot read untouched instead of replacing it", async () => {
    const files = await workspace();
    await write(files.stars, starSeries());
    await write(files.pulls, "{ not json");

    const result = await run(files.args(), options(services()));

    assert.deepEqual(result, { degraded: true });
    assert.equal(await read(files.pulls), "{ not json");
    assert.match(await read(files.out), />Unavailable right now</);
  });
});

describe("when the star refresh fails", () => {
  it("rejects without writing a card, but keeps today's pull snapshot", async () => {
    const files = await workspace();
    await write(files.stars, starSeries());
    await write(files.pulls, pullSeries());
    const beforeStars = await read(files.stars);

    await assert.rejects(run(files.args(), options(services({ stars: () => new Response("nope", { status: 500 }) }))), /500|Failed/);

    assert.equal(await exists(files.out), false);
    assert.equal(await read(files.stars), beforeStars);
    assert.deepEqual(JSON.parse(await read(files.pulls)).points.at(-1), { date: TODAY, pulls: 5_380_865 }, "a missed day cannot be recovered later");
  });

  it("explains that a bootstrap or stored series is needed", async () => {
    const files = await workspace();
    await assert.rejects(run(files.args(), options(services())), /No stored series is available/);
  });
});
