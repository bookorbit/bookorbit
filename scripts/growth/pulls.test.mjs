import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it, mock } from "node:test";

import { dayNumber } from "../chart-kit/format.mjs";
import {
  PullCountError,
  appendSnapshot,
  computeStats,
  describeRate,
  fetchPullCount,
  loadSeries,
  nextMilestone,
  normalizeSeries,
  parseRepository,
  saveSeries,
  updateSeries,
} from "./pulls.mjs";

const IMAGE = "ghcr.io/bookorbit/bookorbit";
const directories = [];

afterEach(async () => {
  mock.restoreAll();
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

const day = (offset, start = "2026-11-01") => new Date((dayNumber(start) + offset) * 86_400_000).toISOString().slice(0, 10);

function history(days, { perDay = 40_000, total = 5_375_103 } = {}) {
  const points = Array.from({ length: days }, (_, index) => ({ date: day(index), pulls: total - (days - 1 - index) * perDay }));
  return { schemaVersion: 1, image: IMAGE, updatedAt: points.at(-1).date, points };
}

describe("identity", () => {
  it("derives the image from the repository, with the package overridable", () => {
    assert.deepEqual(parseRepository("bookorbit/bookorbit"), { owner: "bookorbit", repo: "bookorbit", packageName: "bookorbit", image: IMAGE });
    assert.equal(parseRepository("bookorbit/bookorbit", "server").image, "ghcr.io/bookorbit/server");
  });

  it("rejects anything that is not a plain repository and package name", () => {
    for (const repository of ["bookorbit", "a/b/c", "../x", "a/..", "a/b c", ""])
      assert.throws(() => parseRepository(repository), /Invalid GitHub repository/);
    for (const name of ["a/b", "..", "a b", "x?y"]) assert.throws(() => parseRepository("a/b", name), /Invalid package name/);
  });
});

describe("stored history", () => {
  it("accepts a valid series and stamps it with its last date", () => {
    const series = normalizeSeries(history(3), IMAGE);
    assert.equal(series.updatedAt, day(2));
    assert.equal(series.points.length, 3);
  });

  it("rejects malformed histories", () => {
    const good = history(2);
    assert.throws(() => normalizeSeries(null, IMAGE), /must be a JSON object/);
    assert.throws(() => normalizeSeries({ ...good, schemaVersion: 2 }, IMAGE), /Unsupported/);
    assert.throws(() => normalizeSeries(good, "ghcr.io/other/image"), /belongs to ghcr\.io\/bookorbit\/bookorbit/);
    assert.throws(() => normalizeSeries({ ...good, points: [] }, IMAGE), /at least one point/);
    assert.throws(() => normalizeSeries({ ...good, points: [{ date: "2026-13-01", pulls: 1 }] }, IMAGE), /invalid date/);
    assert.throws(() => normalizeSeries({ ...good, points: [{ date: day(0), pulls: -1 }] }, IMAGE), /invalid pull count/);
    assert.throws(() => normalizeSeries({ ...good, points: [{ date: day(0), pulls: 1.5 }] }, IMAGE), /invalid pull count/);
    assert.throws(
      () =>
        normalizeSeries(
          {
            ...good,
            points: [
              { date: day(1), pulls: 1 },
              { date: day(0), pulls: 2 },
            ],
          },
          IMAGE,
        ),
      /strictly increasing/,
    );
  });

  it("round-trips through an atomically written file", async () => {
    const directory = await mkdtemp(join(tmpdir(), "pulls-"));
    directories.push(directory);
    const path = join(directory, "series.json");

    await saveSeries(path, history(4));
    assert.deepEqual(await loadSeries(path, IMAGE), history(4));
  });

  it("treats a missing or empty file as no history and reports broken JSON by path", async () => {
    const directory = await mkdtemp(join(tmpdir(), "pulls-"));
    directories.push(directory);

    assert.equal(await loadSeries(join(directory, "absent.json"), IMAGE), undefined);
    await writeFile(join(directory, "empty.json"), "  \n");
    assert.equal(await loadSeries(join(directory, "empty.json"), IMAGE), undefined);
    await writeFile(join(directory, "broken.json"), "{nope");
    await assert.rejects(() => loadSeries(join(directory, "broken.json"), IMAGE), /broken\.json is not valid JSON/);
  });

  it("replaces a same-day snapshot, keeps order and refuses the future", () => {
    const points = [
      { date: day(0), pulls: 100 },
      { date: day(1), pulls: 150 },
    ];

    assert.deepEqual(appendSnapshot(points, day(1), 160), [
      { date: day(0), pulls: 100 },
      { date: day(1), pulls: 160 },
    ]);
    assert.deepEqual(
      appendSnapshot(points, day(2), 200).map((point) => point.pulls),
      [100, 150, 200],
    );
    assert.deepEqual(appendSnapshot([], day(0), 5), [{ date: day(0), pulls: 5 }]);
    assert.throws(() => appendSnapshot(points, day(0), 1), /future point/);
    assert.throws(() => appendSnapshot(points, "nope", 1), /ISO date/);
    assert.throws(() => appendSnapshot(points, day(2), -1), /non-negative integer/);
  });
});

describe("reading the live count", () => {
  const target = { owner: "bookorbit", repo: "bookorbit", packageName: "bookorbit" };

  it("reads the raw count from the service", async () => {
    const fetchImpl = mock.fn(async () => Response.json({ downloadCount: "5.4M", downloadCountRaw: 5_375_103, success: true }));

    assert.equal(await fetchPullCount(target, { fetchImpl }), 5_375_103);
    assert.equal(String(fetchImpl.mock.calls[0].arguments[0]), "https://ghcr-badge.elias.eu.org/api/bookorbit/bookorbit/bookorbit");
  });

  it("fails loudly rather than drawing a wrong number", async () => {
    const respond = (payload, init) => ({
      fetchImpl: async () => (typeof payload === "string" ? new Response(payload, init) : Response.json(payload, init)),
    });

    await assert.rejects(() => fetchPullCount(target, respond({}, { status: 503 })), /HTTP 503/);
    await assert.rejects(() => fetchPullCount(target, respond("<html>", {})), /not valid JSON/);
    await assert.rejects(() => fetchPullCount(target, respond({ success: false })), /no usable count/);
    await assert.rejects(() => fetchPullCount(target, respond({ downloadCountRaw: "5375103" })), PullCountError);
    await assert.rejects(() => fetchPullCount(target, respond({ downloadCountRaw: -1 })), /no usable count/);
    await assert.rejects(() => fetchPullCount(target, respond({ downloadCountRaw: 1.5 })), /no usable count/);
  });

  it("refuses oversized responses before reading them", async () => {
    const fetchImpl = async () => new Response("{}", { headers: { "content-length": "99999999" } });
    await assert.rejects(() => fetchPullCount(target, { fetchImpl }), /exceeds/);

    const streamed = async () => new Response("x".repeat(200_000));
    await assert.rejects(() => fetchPullCount(target, { fetchImpl: streamed }), /exceeds/);
  });

  it("appends today's snapshot to the stored history", async () => {
    const existing = history(3, { total: 5_000_000 });
    const fetchImpl = async () => Response.json({ downloadCountRaw: 5_100_000 });
    const series = await updateSeries({ image: IMAGE, ...target, existingSeries: existing, today: day(3), fetchImpl });

    assert.equal(series.points.length, 4);
    assert.equal(series.points.at(-1).pulls, 5_100_000);
    assert.equal(series.updatedAt, day(3));
    assert.equal(existing.points.length, 3, "the stored history is not mutated");
  });

  it("starts a history when none exists", async () => {
    const series = await updateSeries({ image: IMAGE, ...target, today: day(0), fetchImpl: async () => Response.json({ downloadCountRaw: 7 }) });
    assert.deepEqual(series.points, [{ date: day(0), pulls: 7 }]);
  });

  it("does not touch the history when the service fails", async () => {
    await assert.rejects(
      () => updateSeries({ image: IMAGE, ...target, existingSeries: history(2), fetchImpl: async () => new Response("", { status: 500 }) }),
      /HTTP 500/,
    );
  });
});

describe("rates", () => {
  it("shows nothing but the total on the first run", () => {
    const stats = computeStats(history(1).points);

    assert.equal(stats.total, 5_375_103);
    assert.deepEqual([stats.last7, stats.perDay], [undefined, undefined]);
  });

  it("offers the pace once a week of history exists", () => {
    assert.equal(computeStats(history(7).points).last7, undefined, "six days of gain is not a week");

    const week = computeStats(history(8).points);
    assert.equal(week.last7, 7 * 40_000);
    assert.equal(week.perDay, 40_000);
  });

  it("measures against the snapshot a week before the latest", () => {
    const points = [
      { date: day(0), pulls: 100 },
      { date: day(2), pulls: 300 },
      { date: day(9), pulls: 1000 },
    ];
    assert.equal(computeStats(points).last7, 700, "day 2 is the base for day 9");
  });

  it("will not measure a window against a base that is stale", () => {
    const sparse = [
      { date: day(0), pulls: 100 },
      { date: day(40), pulls: 500 },
    ];

    assert.equal(computeStats(sparse).last7, undefined, "the nearest earlier point is 33 days old");
  });

  it("accepts a base up to two days older than the window", () => {
    const points = [
      { date: day(0), pulls: 100 },
      { date: day(9), pulls: 1000 },
    ];
    assert.equal(computeStats(points).last7, 900, "day 0 is two days before the window starts");
    assert.equal(
      computeStats([
        { date: day(0), pulls: 100 },
        { date: day(10), pulls: 1000 },
      ]).last7,
      undefined,
    );
  });

  it("never reports a negative gain", () => {
    const points = [
      { date: day(0), pulls: 900 },
      { date: day(7), pulls: 800 },
    ];
    assert.equal(computeStats(points).last7, 0);
  });
});

describe("pace", () => {
  it("speaks in the unit that keeps the figure above one", () => {
    assert.deepEqual(describeRate(44_642), { figure: "31", label: "pulls every minute" });
    assert.deepEqual(describeRate(1440), { figure: "1", label: "pull every minute" });
    assert.deepEqual(describeRate(600), { figure: "25", label: "pulls every hour" });
    assert.deepEqual(describeRate(3), { figure: "3", label: "pulls every day" });
    assert.deepEqual(describeRate(1.5), { figure: "1.5", label: "pulls every day" });
    assert.deepEqual(describeRate(0.5), { figure: "3.5", label: "pulls every week" });
    assert.deepEqual(describeRate(1 / 7), { figure: "1", label: "pull every week" });
  });

  it("has nothing to say when nobody pulled", () => {
    assert.equal(describeRate(0), undefined);
    assert.equal(describeRate(Number.NaN), undefined);
    assert.equal(describeRate(undefined), undefined);
  });

  it("never prints a rate that rounds to zero", () => {
    for (const perDay of [0.15, 0.9, 7, 123, 1e6]) assert.doesNotMatch(describeRate(perDay).figure, /^0(\.0)?$/);
    assert.equal(describeRate(0.001), undefined, "less than a pull a week is not a rate worth printing");
  });
});

describe("milestones", () => {
  it("aims at the next round number of the total's own magnitude", () => {
    assert.deepEqual(nextMilestone(5_375_103), { step: 1_000_000, next: 6_000_000, previous: 5_000_000, progress: 0.375103 });
    assert.equal(nextMilestone(950_000).next, 1_000_000);
    assert.equal(nextMilestone(12_345_678).next, 20_000_000);
  });

  it("moves on once a milestone is reached", () => {
    assert.deepEqual(nextMilestone(6_000_000), { step: 1_000_000, next: 7_000_000, previous: 6_000_000, progress: 0 });
  });

  it("never sets a goal smaller than ten, so a brand new package reads sensibly", () => {
    assert.deepEqual(nextMilestone(0), { step: 10, next: 10, previous: 0, progress: 0 });
    assert.equal(nextMilestone(4).next, 10);
    assert.equal(nextMilestone(10).next, 20);
  });
});
