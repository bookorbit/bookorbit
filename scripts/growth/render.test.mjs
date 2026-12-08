import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { dateFromDayNumber, dayNumber } from "../chart-kit/format.mjs";
import { assertSoundSvg, declaredSize, distanceToCurve } from "../chart-kit/test-utils.mjs";
import { describePace, odometerTiles, renderSvg } from "./render.mjs";

const REPOSITORY = "bookorbit/bookorbit";
const IMAGE = "ghcr.io/bookorbit/bookorbit";
const TODAY = "2026-07-19";

function starSeries(overrides = {}) {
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

function dailySeries(days, { start = "2026-01-01", gainPerDay = 10, updatedAt } = {}) {
  const first = dayNumber(start);
  const points = Array.from({ length: days }, (_, index) => ({ date: dateFromDayNumber(first + index), stars: (index + 1) * gainPerDay }));
  return starSeries({ points, lastExactFetch: undefined, updatedAt: updatedAt ?? points.at(-1).date });
}

function pullSeries(days, { perDay = 40_000, total = 5_375_103, end = TODAY } = {}) {
  const last = dayNumber(end);
  const points = Array.from({ length: days }, (_, index) => ({
    date: dateFromDayNumber(last - (days - 1 - index)),
    pulls: total - (days - 1 - index) * perDay,
  }));
  return { schemaVersion: 1, image: IMAGE, updatedAt: end, points };
}

const detailed = () => dailySeries(200, { gainPerDay: 35, updatedAt: TODAY });
const card = (pulls = pullSeries(1), options = {}) => renderSvg({ stars: detailed(), pulls, ...options });

// A gap of 27 days with no snapshot, the case where a milestone has no exact day.
const gapped = () =>
  starSeries({
    lastExactFetch: "2026-07-27",
    points: [
      { date: "2026-05-15", stars: 1 },
      { date: "2026-06-14", stars: 1000 },
      { date: "2026-07-27", stars: 1768 },
      { date: "2026-08-23", stars: 2931 },
      { date: "2026-08-24", stars: 3000 },
      { date: "2026-10-01", stars: 5012 },
      { date: "2026-12-05", stars: 6989 },
    ],
    updatedAt: "2026-12-05",
  });

const trajectoryOf = (svg) => /d="(M[^"]+)" fill="none" stroke="url\(#trail\)" stroke-width="2"/.exec(svg)[1];
const sparkles = (svg) =>
  [...svg.matchAll(/<circle cx="([\d.]+)" cy="([\d.]+)" r="2\.04" fill="#fff"\/>/g)].map((match) => [Number(match[1]), Number(match[2])]);

describe("card", () => {
  it("renders a sound, deterministic, self-contained card", () => {
    const svg = card();

    assertSoundSvg(svg);
    assert.equal(svg, card());
    assert.deepEqual(declaredSize(svg), { width: 720, height: 472 });
    assert.match(svg, /<title id="title">bookorbit\/bookorbit growth<\/title>/);
    assert.match(svg, />Growth</);
    assert.match(svg, />Updated Jul 19, 2026</);
    assert.match(svg, /It has been pulled 5,375,103 times/);
  });

  it("leads with the live total and the growth figures", () => {
    const svg = card();

    assert.match(svg, />7,000</);
    assert.match(svg, />GitHub stars</);
    assert.match(svg, />\+1,050</);
    assert.match(svg, />last 30 days</);
    assert.match(svg, />\+245</);
    assert.match(svg, />last 7 days</);
    assert.match(svg, />best day, /);
  });

  it("escapes repository text used in SVG markup", () => {
    const svg = renderSvg({ stars: { ...detailed(), repository: "book&orbit/<chart>" }, pulls: pullSeries(1) });

    assert.match(svg, /book&amp;orbit\/&lt;chart&gt;/);
    assert.doesNotMatch(svg, /book&orbit\/<chart>/);
  });

  it("keeps a long history small", () => {
    assert.ok(
      renderSvg({ stars: dailySeries(900), pulls: pullSeries(1, { end: dateFromDayNumber(dayNumber("2026-01-01") + 899) }) }).length < 60_000,
    );
  });
});

describe("star chart", () => {
  it("marks milestones with the day they were reached", () => {
    const svg = card();

    for (const value of ["2,500", "5,000"]) assert.match(svg, new RegExp(`>${value}<`));
    assert.match(svg, />Milestone</);
    assert.doesNotMatch(svg, /estimated between two snapshots/);
  });

  it("puts every milestone sparkle on the drawn line", () => {
    for (const stars of [detailed(), gapped(), dailySeries(900, { start: "2024-03-10", gainPerDay: 12 })]) {
      const svg = renderSvg({ stars, pulls: pullSeries(1, { end: stars.updatedAt }) });
      const path = trajectoryOf(svg);
      const found = sparkles(svg);

      assert.ok(found.length >= 2, "the check must meet milestones");
      for (const [x, y] of found)
        assert.ok(distanceToCurve(path, [x, y]) < 0.05, `a sparkle sits ${distanceToCurve(path, [x, y]).toFixed(2)}px off the line`);
    }
  });

  it("explains an estimated milestone and dates it inside the gap, on the curve", () => {
    const svg = renderSvg({ stars: gapped(), pulls: pullSeries(1, { end: "2026-12-05" }) });
    const [, month, dayOfMonth] = />~(Jul|Aug) (\d+)</.exec(svg);
    const date = Date.UTC(2026, month === "Jul" ? 6 : 7, Number(dayOfMonth));

    assert.ok(date > Date.UTC(2026, 6, 27) && date < Date.UTC(2026, 7, 23), `~${month} ${dayOfMonth} is outside the snapshot gap`);
    assert.match(svg, /~ estimated between two snapshots/);
  });

  it("only draws and explains release ticks when releases fall inside the chart", () => {
    assert.doesNotMatch(card(), />Release</);
    assert.doesNotMatch(card(pullSeries(1), { releases: ["2020-01-01", "2030-01-01"] }), />Release</);

    const svg = card(pullSeries(1), { releases: ["2026-03-01", "2026-03-01", "2026-05-01"] });
    assert.match(svg, />Release</);
    assert.equal(svg.match(/stroke-opacity="\.55" stroke-width="1\.25"/g).length, 2, "one tick per distinct release day");
  });

  it("shows a net loss with a minus sign instead of a broken plus", () => {
    const shrinking = starSeries({
      points: [
        { date: "2026-01-01", stars: 100 },
        { date: "2026-01-20", stars: 400 },
        { date: "2026-02-20", stars: 380 },
      ],
      updatedAt: "2026-02-20",
    });
    const svg = renderSvg({ stars: shrinking, pulls: pullSeries(1) });

    assert.match(svg, />-20</);
    assert.doesNotMatch(svg, /\+-/);
  });

  it("renders a brand new repository with only two points", () => {
    const fresh = starSeries({
      points: [
        { date: "2026-05-15", stars: 1 },
        { date: "2026-05-16", stars: 11 },
      ],
      updatedAt: "2026-05-16",
    });
    const svg = renderSvg({ stars: fresh, pulls: pullSeries(1) });

    assertSoundSvg(svg);
    assert.match(svg, />May 15</);
    assert.match(svg, />May 16</);
    assert.throws(
      () => renderSvg({ stars: starSeries({ points: [{ date: "2026-05-15", stars: 1 }] }), pulls: pullSeries(1) }),
      /At least two star data points/,
    );
  });

  it("labels multi-year charts with the year", () => {
    const svg = renderSvg({ stars: dailySeries(900, { start: "2024-03-10", gainPerDay: 12 }), pulls: pullSeries(1) });

    assert.match(svg, />Apr 2024</, "the first tick names its year");
    assert.match(svg, />Apr 2025</, "the year is named again when it changes");
    assert.match(svg, />Apr 2026</);
    assert.doesNotMatch(svg, />Aug 2025</, "later ticks in the same year stay short");
  });

  it("keeps bright background stars out of the plot, where they would read as milestones", () => {
    let seen = 0;
    for (let seed = 1; seed <= 300; seed += 1) {
      const svg = renderSvg({ stars: detailed(), pulls: pullSeries(1), seed });
      const bright = [
        ...svg.matchAll(
          /<g opacity="0\.\d+"><circle cx="([\d.]+)" cy="([\d.]+)" r="[\d.]+" fill="url\(#starHalo\)"\/><rect [^>]*fill="url\(#spikeH\)"/g,
        ),
      ];

      for (const [, cx, cy] of bright) {
        seen += 1;
        const inside = Number(cx) > 40 && Number(cx) < 706 && Number(cy) > 136 && Number(cy) < 300;
        assert.ok(!inside, `a bright star sits in the plot at ${cx},${cy} with seed ${seed}`);
      }
    }
    assert.ok(seen > 0, "the check must meet a bright star");
  });
});

describe("pulls dock", () => {
  it("draws the live total, one tile per digit, with the last two lit", () => {
    const svg = card();
    const tiles = [...svg.matchAll(/<rect [^>]*fill="url\(#tile\)"[^>]*>/g)];

    assert.equal(tiles.length, 7);
    assert.equal(tiles.filter((tile) => tile[0].includes("#ffcf6b")).length, 2);
    assert.match(svg, />6,000,000</);
    assert.match(svg, />624,897 to go</);
  });

  it("labels the ends of the track on the first run, when no pace is known", () => {
    const svg = card(pullSeries(1));

    assert.match(svg, />5M</);
    assert.match(svg, />6M</);
    assert.doesNotMatch(svg, /pulls? every|away</);
  });

  it("swaps the end labels for the rate and the estimate once a week of history exists", () => {
    const svg = card(pullSeries(8, { perDay: 44_642 }));

    assert.match(svg, />31 pulls every minute</);
    assert.match(svg, />about 14 days away</);
    assert.doesNotMatch(svg, />5M<|>6M</);
    assert.match(card(pullSeries(8, { perDay: 3 })), />3 pulls every day</, "a small package is not measured in minutes");
    assert.doesNotMatch(card(pullSeries(8, { perDay: 0 })), /pulls? every|away</, "no pace means no estimate");
  });

  it("says so honestly when the next milestone is far off or close", () => {
    assert.match(card(pullSeries(8, { perDay: 1 })), />over a year away</);
    assert.match(card(pullSeries(8, { perDay: 700_000 })), />about 1 day away</);
  });

  it("says when the count is older than the card", () => {
    const stale = card(pullSeries(3, { end: "2026-07-17" }));

    assert.match(stale, />as of Jul 17</);
    assert.doesNotMatch(card(), /as of/);
  });

  it("says plainly when the pull count is unavailable", () => {
    const svg = card(null);

    assertSoundSvg(svg);
    assert.match(svg, />Unavailable right now</);
    assert.doesNotMatch(svg, /fill="url\(#tile\)"/);
    assert.doesNotMatch(svg, /container registry/);
    assert.match(svg, />7,000</, "the stars are unaffected");
  });

  it("scales a very large total to fit beside the milestone", () => {
    const svg = card(pullSeries(8, { total: 1_284_500_000 }));
    const tiles = [...svg.matchAll(/<rect x="([\d.]+)" y="[\d.]+" width="([\d.]+)" height="40" rx="8" fill="url\(#tile\)"/g)];

    assertSoundSvg(svg);
    assert.equal(tiles.length, 10);
    for (const [, x, width] of tiles) assert.ok(Number(x) + Number(width) <= 46 + 262, "a tile ran into the milestone");
  });

  it("keeps the milestone planet on its track", () => {
    for (const total of [5_000_000, 5_375_103, 5_999_999]) {
      const [, x] = /<g transform="translate\(([\d.]+) 402\)">/.exec(card(pullSeries(8, { total })));
      assert.ok(Number(x) >= 334 && Number(x) <= 674, `planet at ${x} for ${total}`);
    }
  });

  it("sizes the odometer tiles to the space they have", () => {
    assert.equal(odometerTiles(1).width, 40, "a short number does not balloon");
    assert.ok(odometerTiles(9).width < odometerTiles(7).width);
    for (const digits of [7, 8, 9, 10, 12]) {
      const { width, commas } = odometerTiles(digits);
      assert.ok(digits * (width + 4) - 4 + commas * 10 <= 262, `${digits} digits overflow the odometer`);
      assert.ok(width >= 14, "tiles must stay legible");
    }
  });

  it("describes the pace in whole days", () => {
    assert.equal(describePace(624_897, 44_642), "about 14 days away");
    assert.equal(describePace(10, 1000), "about 1 day away");
    assert.equal(describePace(1_000_000, 1), "over a year away");
    assert.equal(describePace(1000, 0), undefined);
    assert.equal(describePace(1000, undefined), undefined);
  });
});
