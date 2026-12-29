import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it, mock } from "node:test";

import {
  HistoryLimitError,
  appendSnapshot,
  buildExactSeries,
  buildMonthTicks,
  computeGrowth,
  condensePoints,
  fetchReleaseDates,
  fetchStarDates,
  loadSeries,
  normalizeSeries,
  pickMilestones,
  saveSeries,
  starsOn,
  updateSeries,
} from "./stars.mjs";

const REPOSITORY = "bookorbit/bookorbit";
const temporaryDirectories = [];

function dateFromDay(value) {
  return new Date(value * 86_400_000).toISOString().slice(0, 10);
}

afterEach(async () => {
  mock.restoreAll();
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

function series(overrides = {}) {
  return {
    schemaVersion: 1,
    repository: REPOSITORY,
    updatedAt: "2026-07-27",
    lastExactFetch: "2026-07-26",
    source: "snapshot",
    points: [
      { date: "2026-05-15", stars: 1 },
      { date: "2026-06-15", stars: 540 },
      { date: "2026-07-27", stars: 1768 },
    ],
    ...overrides,
  };
}

describe("series data", () => {
  it("collapses exact timestamps into cumulative daily points", () => {
    assert.deepEqual(buildExactSeries(["2026-05-16", "2026-05-15", "2026-05-16", "2026-05-18"], "2026-05-20"), [
      { date: "2026-05-15", stars: 1 },
      { date: "2026-05-16", stars: 3 },
      { date: "2026-05-18", stars: 4 },
      { date: "2026-05-20", stars: 4 },
    ]);
  });

  it("replaces a same-day snapshot and permits legitimate decreases", () => {
    assert.deepEqual(
      appendSnapshot(
        [
          { date: "2026-07-26", stars: 101 },
          { date: "2026-07-27", stars: 103 },
        ],
        "2026-07-27",
        100,
      ),
      [
        { date: "2026-07-26", stars: 101 },
        { date: "2026-07-27", stars: 100 },
      ],
    );
  });

  it("rejects exact timestamps in the future", () => {
    assert.throws(() => buildExactSeries(["2026-07-28"], "2026-07-27"), /in the future/);
  });

  it("rejects repository mismatches and duplicate dates", () => {
    assert.throws(() => normalizeSeries(series({ repository: "someone/else" }), REPOSITORY), /belongs to someone\/else/);
    assert.throws(
      () =>
        normalizeSeries(
          series({
            points: [
              { date: "2026-07-27", stars: 10 },
              { date: "2026-07-27", stars: 11 },
            ],
          }),
          REPOSITORY,
        ),
      /strictly increasing/,
    );
  });

  it("round-trips an atomically written series", async () => {
    const directory = await mkdtemp(join(tmpdir(), "bookorbit-star-history-"));
    temporaryDirectories.push(directory);
    const path = join(directory, "series.json");

    await saveSeries(path, series());

    assert.deepEqual(await loadSeries(path, REPOSITORY), series());
  });

  it("reports malformed JSON with its path", async () => {
    const directory = await mkdtemp(join(tmpdir(), "bookorbit-star-history-"));
    temporaryDirectories.push(directory);
    const path = join(directory, "broken.json");
    await writeFile(path, "{", "utf8");

    await assert.rejects(loadSeries(path, REPOSITORY), /broken\.json is not valid JSON/);
  });
});

describe("GitHub data sources", () => {
  it("requests timestamped stargazers and returns sorted dates", async () => {
    const fetchImpl = mock.fn(async (_url, options) => {
      assert.equal(options.headers.Accept, "application/vnd.github.star+json");
      return new Response(JSON.stringify([{ starred_at: "2026-05-16T03:20:51Z" }, { starred_at: "2026-05-15T18:12:51Z" }]), { status: 200 });
    });

    assert.deepEqual(await fetchStarDates(REPOSITORY, "token", { fetchImpl }), ["2026-05-15", "2026-05-16"]);
    assert.equal(fetchImpl.mock.callCount(), 1);
  });

  it("fails instead of silently truncating exact history", async () => {
    const fetchImpl = async () =>
      new Response(JSON.stringify([{ starred_at: "2026-05-15T18:12:51Z" }]), {
        status: 200,
      });

    await assert.rejects(
      fetchStarDates(REPOSITORY, "token", {
        fetchImpl,
        maxPages: 1,
        perPage: 1,
      }),
      HistoryLimitError,
    );
  });

  it("rejects oversized API responses before reading them", async () => {
    const fetchImpl = async () =>
      new Response("[]", {
        status: 200,
        headers: { "content-length": "2000001" },
      });

    await assert.rejects(fetchStarDates(REPOSITORY, "token", { fetchImpl }), /exceeds 2000000 bytes/);
  });

  it("rejects invalid repository identifiers", async () => {
    await assert.rejects(fetchStarDates("../private", "token", { fetchImpl: mock.fn() }), /Invalid GitHub repository/);
  });

  it("falls back to the current count while preserving exact-history metadata", async () => {
    mock.method(console, "warn", () => {});
    const fetchImpl = async (url) => {
      if (String(url).includes("/stargazers")) {
        return new Response(JSON.stringify({ message: "Forbidden" }), {
          status: 403,
        });
      }
      return new Response(JSON.stringify({ stargazers_count: 1771 }), {
        status: 200,
      });
    };

    const updated = await updateSeries({
      repository: REPOSITORY,
      existingSeries: series(),
      exactToken: "exact-token",
      metadataToken: "metadata-token",
      today: "2026-07-28",
      fetchImpl,
    });

    assert.equal(updated.source, "snapshot");
    assert.equal(updated.lastExactFetch, "2026-07-26");
    assert.deepEqual(updated.points.at(-1), {
      date: "2026-07-28",
      stars: 1771,
    });
  });
});

function dailySeries(days, { start = "2026-01-01", gainPerDay = 10, lastExactFetch, updatedAt } = {}) {
  const first = Date.parse(`${start}T00:00:00Z`) / 86_400_000;
  const points = Array.from({ length: days }, (_, index) => ({ date: dateFromDay(first + index), stars: (index + 1) * gainPerDay }));
  return series({ points, lastExactFetch, updatedAt: updatedAt ?? points.at(-1).date });
}

describe("growth figures", () => {
  const points = [
    { date: "2026-05-01", stars: 100 },
    { date: "2026-05-02", stars: 130 },
    { date: "2026-05-03", stars: 300 },
    { date: "2026-05-05", stars: 310 },
  ];

  it("reads the star count at the end of a date", () => {
    assert.equal(starsOn(points, "2026-05-02"), 130);
    assert.equal(starsOn(points, "2026-05-04"), 300, "a missing day carries the previous count");
    assert.equal(starsOn(points, "2026-04-01"), 0, "nothing existed before the first point");
  });

  it("measures the last 7 and 30 days against the count at the start of the window", () => {
    const growth = computeGrowth(dailySeries(40).points);
    assert.equal(growth.last7, 70);
    assert.equal(growth.last30, 300);
  });

  it("finds the best day from consecutive snapshots only", () => {
    assert.deepEqual(computeGrowth(points, undefined).bestDay, { date: "2026-05-03", gain: 170 });
  });

  it("does not credit a snapshot gap to a single day", () => {
    const gapped = [
      { date: "2026-05-01", stars: 100 },
      { date: "2026-05-02", stars: 110 },
      { date: "2026-05-20", stars: 900 },
    ];
    assert.deepEqual(computeGrowth(gapped, undefined).bestDay, { date: "2026-05-02", gain: 10 });
  });

  it("reads a gap in exact history as days with no new stars", () => {
    const gapped = [
      { date: "2026-05-01", stars: 100 },
      { date: "2026-05-02", stars: 110 },
      { date: "2026-05-20", stars: 900 },
    ];
    assert.deepEqual(computeGrowth(gapped, "2026-05-20").bestDay, { date: "2026-05-20", gain: 790 });
  });

  it("has no best day when nothing is comparable", () => {
    assert.equal(
      computeGrowth(
        [
          { date: "2026-05-01", stars: 5 },
          { date: "2026-05-09", stars: 50 },
        ],
        undefined,
      ).bestDay,
      undefined,
    );
  });

  it("marks round milestones, skipping the earliest ones and capping the count", () => {
    const marks = pickMilestones(dailySeries(700).points);

    assert.ok(marks.length > 0 && marks.length <= 3);
    assert.ok(
      marks.every((mark) => mark.value >= 7000 * 0.08),
      "a milestone inside the first few percent is dropped",
    );
  });

  it("chooses the three most recent milestones that clear the share threshold", () => {
    const marks = pickMilestones([
      { date: "2026-01-01", stars: 1 },
      { date: "2026-01-02", stars: 6989 },
    ]);
    assert.deepEqual(
      marks.map((mark) => mark.value),
      [1000, 2500, 5000],
    );
  });

  it("flags a milestone reached across a snapshot gap and places it between the two points", () => {
    const marks = pickMilestones(
      [
        { date: "2026-07-01", stars: 1000 },
        { date: "2026-07-11", stars: 3000 },
      ],
      undefined,
    );
    const estimated = marks.find((mark) => mark.value === 2500);

    assert.equal(estimated.estimated, true);
    assert.equal(estimated.day, Date.parse("2026-07-01T00:00:00Z") / 86_400_000 + 8, "1500 of 2000 stars across a 10 day gap");
    assert.equal(estimated.stars, 2500);
  });

  it("treats a milestone on a consecutive day or in the exact region as exact", () => {
    const consecutive = pickMilestones([
      { date: "2026-07-01", stars: 2400 },
      { date: "2026-07-02", stars: 2600 },
    ]).find((mark) => mark.value === 2500);
    assert.equal(consecutive.estimated, false);
    assert.equal(consecutive.stars, 2600, "the marker sits on the curve, not below it");

    const exact = pickMilestones(
      [
        { date: "2026-07-01", stars: 1000 },
        { date: "2026-07-11", stars: 3000 },
      ],
      "2026-07-11",
    ).find((mark) => mark.value === 2500);
    assert.equal(exact.estimated, false);
    assert.equal(exact.day, Date.parse("2026-07-11T00:00:00Z") / 86_400_000, "a gap in exact history means no stars until that day");
  });

  it("builds month ticks and thins them for long histories", () => {
    assert.deepEqual(buildMonthTicks("2026-05-15", "2026-08-02"), ["2026-06-01", "2026-07-01", "2026-08-01"]);
    assert.deepEqual(buildMonthTicks("2026-05-15", "2026-05-30"), []);
    assert.ok(buildMonthTicks("2020-01-01", "2026-12-05").length <= 8);
  });
});

describe("release markers", () => {
  const release = (published_at, extra = {}) => ({ published_at, draft: false, prerelease: false, ...extra });

  it("collects published release days, skipping drafts and prereleases", async () => {
    const fetchImpl = mock.fn(async () =>
      Response.json([
        release("2026-08-23T01:26:02Z"),
        release("2026-08-23T09:00:00Z"),
        release("2026-09-14T05:25:20Z"),
        release("2026-09-30T00:00:00Z", { draft: true }),
        release("2026-10-01T00:00:00Z", { prerelease: true }),
        release(null),
      ]),
    );

    assert.deepEqual(await fetchReleaseDates(REPOSITORY, "token", { fetchImpl }), ["2026-08-23", "2026-09-14"]);
    assert.match(String(fetchImpl.mock.calls[0].arguments[0]), /repos\/bookorbit\/bookorbit\/releases\?per_page=100&page=1/);
    assert.equal(fetchImpl.mock.calls[0].arguments[1].headers.Authorization, "Bearer token");
  });

  it("pages until a short batch and stops at the page limit", async () => {
    const batches = [[release("2026-01-01T00:00:00Z"), release("2026-01-02T00:00:00Z")], [release("2026-01-03T00:00:00Z")]];
    const fetchImpl = mock.fn(async () => Response.json(batches.shift()));
    assert.deepEqual(await fetchReleaseDates(REPOSITORY, "token", { fetchImpl, perPage: 2 }), ["2026-01-01", "2026-01-02", "2026-01-03"]);
    assert.equal(fetchImpl.mock.callCount(), 2);

    const endless = mock.fn(async () => Response.json([release("2026-01-01T00:00:00Z"), release("2026-01-02T00:00:00Z")]));
    await fetchReleaseDates(REPOSITORY, "token", { fetchImpl: endless, perPage: 2, maxPages: 3 });
    assert.equal(endless.mock.callCount(), 3);
  });

  it("rejects failed requests and malformed payloads", async () => {
    await assert.rejects(
      () => fetchReleaseDates(REPOSITORY, "token", { fetchImpl: async () => Response.json({ message: "Bad credentials" }, { status: 401 }) }),
      /401/,
    );
    await assert.rejects(
      () => fetchReleaseDates(REPOSITORY, "token", { fetchImpl: async () => Response.json({ unexpected: true }) }),
      /invalid release response/,
    );
  });
});

describe("rendered points", () => {
  it("condenses long histories so the card stays small", () => {
    const points = Array.from({ length: 900 }, (_, index) => ({
      date: dateFromDay(20_000 + index),
      stars: index + 1,
    }));

    const condensed = condensePoints(points);

    assert.ok(condensed.length <= 180);
    assert.deepEqual(condensed[0], points[0]);
    assert.deepEqual(condensed.at(-1), points.at(-1));
    assert.ok(condensed.every((point, index) => index === 0 || point.date > condensed[index - 1].date));
    assert.equal(condensePoints(points.slice(0, 40)).length, 40);
  });
});
