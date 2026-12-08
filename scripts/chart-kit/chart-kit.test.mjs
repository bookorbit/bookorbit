import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  dateFromDayNumber,
  dayNumber,
  formatCompact,
  formatCount,
  formatDay,
  isIsoDate,
  linearScale,
  niceAxis,
  seededRandom,
  weekStart,
  weekdayOf,
} from "./format.mjs";
import { KEEP_CLEAR, chartFrame, monotoneCrossing, monotonePath, planet, starGlyph, statBand, text, textBoxes } from "./svg.mjs";
import { assertSoundSvg, distanceToCurve } from "./test-utils.mjs";

describe("formatting", () => {
  it("round-trips ISO dates and day numbers", () => {
    assert.equal(dateFromDayNumber(dayNumber("2026-12-05")), "2026-12-05");
    assert.equal(dayNumber("2026-12-06") - dayNumber("2026-12-05"), 1);
  });

  it("validates ISO dates strictly", () => {
    assert.equal(isIsoDate("2026-02-28"), true);
    assert.equal(isIsoDate("2026-02-30"), false);
    assert.equal(isIsoDate("2026-13-01"), false, "an impossible month is rejected, not thrown on");
    assert.equal(isIsoDate("2026-00-10"), false);
    assert.equal(isIsoDate("2026-2-3"), false);
    assert.equal(isIsoDate(undefined), false);
  });

  it("starts weeks on Monday", () => {
    const sunday = dayNumber("2026-12-06");
    const monday = dayNumber("2026-11-30");
    assert.equal(weekdayOf(monday), 0);
    assert.equal(weekdayOf(sunday), 6);
    assert.equal(weekStart(sunday), monday);
  });

  it("formats counts and dates in a fixed locale and zone", () => {
    assert.equal(formatCount(1234567), "1,234,567");
    assert.equal(formatCompact(999), "999");
    assert.equal(formatCompact(5375103), "5.4M");
    assert.equal(formatCompact(5_000_000), "5M");
    assert.equal(formatCompact(12_400), "12k");
    assert.equal(formatCompact(1_284_500_000), "1.3B");
    assert.equal(formatCompact(2_000_000_000), "2B");
    assert.equal(formatCompact(15_000_000_000), "15B");
    assert.equal(formatDay(dayNumber("2026-12-05")), "Dec 5");
    assert.equal(formatDay(dayNumber("2026-12-05"), { year: true }), "Dec 5, 2026");
  });

  it("picks round axis steps", () => {
    assert.deepEqual(niceAxis(1768), { maximum: 2000, step: 500 });
    assert.deepEqual(niceAxis(6989), { maximum: 8000, step: 2000 });
    assert.deepEqual(niceAxis(8), { maximum: 10, step: 2.5 });
  });

  it("scales linearly and survives an empty domain", () => {
    assert.equal(linearScale(0, 10, 0, 100)(5), 50);
    assert.ok(Number.isFinite(linearScale(3, 3, 0, 100)(3)));
  });

  it("produces the same random sequence for the same seed", () => {
    const a = seededRandom(7);
    const b = seededRandom(7);
    assert.deepEqual([a(), a(), a()], [b(), b(), b()]);
    assert.notEqual(seededRandom(7)(), seededRandom(8)());
  });
});

describe("primitives", () => {
  it("escapes text content", () => {
    assert.match(text(0, 0, 'A & B <"x">'), />A &amp; B &lt;&quot;x&quot;&gt;</);
  });

  it("draws stars and planets without unresolved values", () => {
    assert.doesNotMatch(starGlyph(10, 10) + planet(10, 10), /NaN|undefined/);
  });

  it("boxes every label by its anchor so the sky can steer around it", () => {
    const [start, end, middle] = textBoxes(
      text(10, 50, "Abcd", { size: 10 }) + text(100, 50, "Abcd", { size: 10, anchor: "end" }) + text(60, 50, "Abcd", { size: 10, anchor: "middle" }),
    );

    assert.equal(start[0], 10);
    assert.equal(end[0] + end[2], 100);
    assert.equal(middle[0] + middle[2] / 2, 60);
    assert.ok(start[1] < 50 && start[1] + start[3] > 50, "the box spans the baseline");
    assert.equal(textBoxes(text(0, 0, "A & B")).length, 1);
  });

  it("never overshoots the data with a monotone curve", () => {
    const points = [
      [0, 100],
      [10, 100],
      [20, 40],
      [30, 40],
      [40, 0],
    ];
    const path = monotonePath(points);
    const ys = [...path.matchAll(/(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/g)].map((match) => Number(match[2]));

    assert.ok(Math.min(...ys) >= 0 && Math.max(...ys) <= 100, "control points stay inside the data range");
    assert.equal(monotonePath([[0, 1]]), "M0,1");
    assert.equal(monotonePath([]), "");
  });

  describe("monotone crossing", () => {
    // Slow growth, a long gap with no data, then a steep climb: the smooth curve bows well away from a straight line across the gap.
    const points = [
      [0, 200],
      [20, 192],
      [60, 178],
      [100, 60],
      [120, 30],
      [140, 24],
    ];

    it("lands on the drawn line, which a straight line across the gap would miss", () => {
      const path = monotonePath(points);
      const crossing = monotoneCrossing(points, 119);
      const straightX = 60 + ((178 - 119) / (178 - 60)) * 40;

      assert.ok(distanceToCurve(path, [crossing.x, crossing.y]) < 0.05, "the crossing is on the curve");
      assert.ok(distanceToCurve(path, [straightX, 119]) > 1, "the straight-line estimate is visibly off it");
      assert.ok(crossing.x > 60 && crossing.x < 100, "inside the gap it crosses");
    });

    it("returns the data point itself when the height is one of the points", () => {
      assert.deepEqual(monotoneCrossing(points, 192), { x: 20, y: 192 });
      assert.deepEqual(monotoneCrossing(points, 200), { x: 0, y: 200 });
      assert.equal(monotoneCrossing(points, 24).x, 140);
    });

    it("is undefined outside the range and for fewer than two points", () => {
      assert.equal(monotoneCrossing(points, 300), undefined);
      assert.equal(monotoneCrossing(points, 5), undefined);
      assert.equal(monotoneCrossing([[0, 1]], 1), undefined);
    });

    it("finds the first crossing on a rising curve as well", () => {
      const rising = [
        [0, 0],
        [10, 5],
        [50, 90],
        [60, 100],
      ];
      const crossing = monotoneCrossing(rising, 50);
      assert.ok(distanceToCurve(monotonePath(rising), [crossing.x, crossing.y]) < 0.05);
    });
  });

  it("tolerates repeated x values", () => {
    assert.doesNotMatch(
      monotonePath([
        [0, 0],
        [0, 5],
        [4, 9],
      ]),
      /NaN|Infinity/,
    );
  });

  it("lays out the stat band with one large figure and its supporting figures", () => {
    const band = statBand("6,989", "GitHub stars", [[220, "+841", "last 30 days", "#5ad69a"]]);
    assert.match(band, />6,989</);
    assert.match(band, />\+841</);
    assert.match(band, /fill="#5ad69a"/);
  });
});

describe("frame", () => {
  const frame = (options = {}) =>
    chartFrame({
      width: 300,
      height: 200,
      title: "T & title",
      description: "A description",
      body: "<g/>",
      seed: 5,
      keepClear: KEEP_CLEAR.header,
      ...options,
    });

  it("is a sound, deterministic svg that carries its own title and description", () => {
    const svg = frame();
    assertSoundSvg(svg);
    assert.equal(svg, frame());
    assert.match(svg, /T &amp; title/);
    assert.match(svg, /viewBox="0 0 300 200"/);
  });

  it("changes the sky with the seed", () => {
    assert.notEqual(frame({ seed: 5 }), frame({ seed: 6 }));
  });

  const starsIn = (svg) =>
    [...svg.matchAll(/<circle cx="([\d.]+)" cy="([\d.]+)" r="([\d.]+)" fill="#(?:cfdcff|f2f6ff|ffe8c8|ffd9a0)"/g)].map((match) => [
      Number(match[1]),
      Number(match[2]),
    ]);

  it("keeps the sky sparse: a few dozen stars, never a dusting", () => {
    const small = starsIn(frame({ width: 720, height: 364, seed: 3 }));
    const tall = starsIn(frame({ width: 720, height: 586, seed: 3 }));

    assert.ok(small.length >= 10 && small.length <= 24, `${small.length} stars on a 720x364 card`);
    assert.ok(tall.length > small.length && tall.length <= 40, `${tall.length} stars on a 720x586 card`);
  });

  it("never lets two stars crowd each other", () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const stars = starsIn(frame({ width: 720, height: 364, seed }));
      for (const [index, [x, y]] of stars.entries()) {
        for (const [px, py] of stars.slice(index + 1))
          assert.ok(Math.hypot(px - x, py - y) >= 29, `two stars ${Math.hypot(px - x, py - y).toFixed(1)}px apart with seed ${seed}`);
      }
    }
  });

  it("never lets a star touch the edge of the card", () => {
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
      for (const [x, y] of starsIn(frame({ width: 720, height: 364, seed }))) {
        assert.ok(x >= 6 && x <= 714 && y >= 6 && y <= 358, `a star sits on the edge at ${x},${y} with seed ${seed}`);
      }
    }
  });

  it("gives bright stars room for their spikes", () => {
    let seen = 0;
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const svg = frame({ width: 720, height: 364, seed });
      for (const [, left, width] of svg.matchAll(/<rect x="([\d.]+)" y="[\d.]+" width="([\d.]+)" height="1" fill="url\(#spikeH\)"/g)) {
        seen += 1;
        assert.ok(Number(left) >= 8 && Number(left) + Number(width) <= 712, `a spike runs off the card at ${left} with seed ${seed}`);
      }
    }
    assert.ok(seen > 0, "the check must actually meet a bright star");
  });

  it("steers stars away from any label in the body", () => {
    const body = text(300, 100, "A label that must stay readable", { size: 14 });
    const stars = starsIn(frame({ width: 720, height: 364, seed: 3, body, keepClear: [] }));
    const [[left, top, width, height]] = textBoxes(body);

    for (const [x, y] of stars) assert.ok(!(x > left && x < left + width && y > top && y < top + height), `a star sits on the label at ${x},${y}`);
  });

  it("keeps stars out of the regions it is told to keep clear", () => {
    const clear = [[40, 40, 120, 80]];
    const svg = frame({ keepClear: clear });
    const dots = starsIn(svg);

    assert.ok(dots.length > 3, "the sky should not be empty");
    for (const [x, y] of dots) {
      assert.ok(!(Number(x) > 40 && Number(x) < 160 && Number(y) > 40 && Number(y) < 120), `a star landed inside the cleared region at ${x},${y}`);
    }
  });

  it("lets a predicate refuse bright stars while keeping the dim ones", () => {
    const spikes = (svg) => svg.match(/fill="url\(#spikeH\)"/g)?.length ?? 0;
    const seeds = [1, 2, 3, 4, 5, 6, 7, 8];
    const open = seeds.map((seed) => frame({ width: 720, height: 364, seed }));
    assert.ok(
      open.some((svg) => spikes(svg) > 0),
      "the check must actually meet a bright star",
    );

    for (const [index, seed] of seeds.entries()) {
      const svg = frame({ width: 720, height: 364, seed, keepClearAt: (x, y, bright) => bright });
      assert.equal(spikes(svg), 0, `a bright star survived with seed ${seed}`);
      assert.ok(starsIn(svg).length >= starsIn(open[index]).length - 3, "the dim stars are untouched");
    }
  });

  it("accepts a predicate for irregular clear areas", () => {
    const svg = frame({ keepClearAt: (x) => x < 150 });
    const xs = starsIn(svg).map(([x]) => x);
    assert.ok(xs.length > 0 && xs.every((x) => x >= 150 - 5));
  });
});
