import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import { dayNumber } from "../chart-kit/format.mjs";
import { assertSoundSvg, declaredSize } from "../chart-kit/test-utils.mjs";
import { buildCalendar, heatLevels, parseArguments, parseTimestamps, readCommitTimestamps, renderSvg, windowStart } from "./generate.mjs";

const TODAY = "2026-12-05"; // a Saturday
const at = (date, hour = 12) => Date.parse(`${date}T${String(hour).padStart(2, "0")}:00:00Z`) / 1000;

describe("arguments", () => {
  it("defaults to the current checkout", () => {
    assert.deepEqual(parseArguments([]), { outputPath: "commit-activity.svg", ref: "HEAD", repositoryPath: "." });
  });

  it("reads flags and rejects unknown or incomplete ones", () => {
    assert.deepEqual(parseArguments(["--out", "x.svg", "--ref", "origin/main", "--repo", "/tmp/repo"]), {
      outputPath: "x.svg",
      ref: "origin/main",
      repositoryPath: "/tmp/repo",
    });
    assert.throws(() => parseArguments(["--nope", "x"]), /Unknown argument/);
    assert.throws(() => parseArguments(["--out"]), /Missing value for --out/);
  });
});

describe("reading git history", () => {
  it("asks git only for commit times, inside the window, without a shell", async () => {
    const execImpl = mock.fn(async () => ({ stdout: "1764900000\n1764813600\n" }));
    const timestamps = await readCommitTimestamps({ ref: "main", repositoryPath: "/tmp/repo", today: TODAY, execImpl });
    const [command, args, options] = execImpl.mock.calls[0].arguments;

    assert.deepEqual(timestamps, [1764900000, 1764813600]);
    assert.equal(command, "git");
    assert.deepEqual(args.slice(0, 4), ["-C", "/tmp/repo", "log", "main"]);
    assert.ok(args.includes("--format=%at"), "no author name or email is ever requested");
    assert.equal(args.at(-1), "--", "the ref cannot be read as a path");
    assert.match(
      args.find((arg) => arg.startsWith("--since=")),
      /^--since=2025-12-01T00:00:00Z$/,
    );
    assert.ok(options.maxBuffer >= 1_000_000 && options.timeout > 0);
  });

  it("refuses refs that could be read as options", async () => {
    for (const ref of ["--output=/tmp/x", "-n1", "", "a b", "main;rm"]) {
      await assert.rejects(() => readCommitTimestamps({ ref, today: TODAY, execImpl: async () => ({ stdout: "" }) }), /Invalid git ref/);
    }
  });

  it("surfaces git failures", async () => {
    await assert.rejects(
      () => readCommitTimestamps({ today: TODAY, execImpl: async () => Promise.reject(new Error("fatal: not a git repository")) }),
      /not a git repository/,
    );
  });

  it("keeps only well-formed timestamps", () => {
    assert.deepEqual(parseTimestamps("100\n\nabc\n200 \n-5\n1e9\n300\n"), [100, 200, 300]);
  });
});

describe("calendar", () => {
  it("spans 53 whole weeks starting on a Monday and ending in the current week", () => {
    const first = windowStart(TODAY);
    assert.equal((new Date(first * 86_400_000).getUTCDay() + 6) % 7, 0, "the first column starts on a Monday");
    assert.equal(dayNumber(TODAY) - first, 52 * 7 + 5, "this Saturday is the sixth day of the last week");
  });

  it("counts commits per UTC day and ignores anything outside the window", () => {
    const calendar = buildCalendar(
      [at("2026-12-05"), at("2026-12-05", 23), at("2026-12-04"), at("2025-11-30"), at("2026-12-06"), at("2020-01-01")],
      TODAY,
    );

    assert.equal(calendar.total, 3);
    assert.equal(calendar.activeDays, 2);
    assert.equal(calendar.counts.get(dayNumber("2026-12-05")), 2);
    assert.deepEqual(calendar.busiest, { day: dayNumber("2026-12-05"), count: 2 });
  });

  it("places a late-evening commit on its UTC day", () => {
    const calendar = buildCalendar([at("2026-11-01", 23) + 3599], TODAY);
    assert.equal(calendar.counts.get(dayNumber("2026-11-01")), 1);
  });

  it("finds the longest streak of consecutive active days", () => {
    const days = ["2026-10-01", "2026-10-02", "2026-10-03", "2026-10-05", "2026-10-06"];
    assert.equal(
      buildCalendar(
        days.map((day) => at(day)),
        TODAY,
      ).longestStreak,
      3,
    );
    assert.equal(buildCalendar([], TODAY).longestStreak, 0);
  });

  it("breaks a busiest-day tie in favour of the earliest day", () => {
    const calendar = buildCalendar([at("2026-10-01"), at("2026-10-09")], TODAY);
    assert.equal(calendar.busiest.day, dayNumber("2026-10-01"));
  });
});

describe("brightness", () => {
  it("spreads active days across the full range", () => {
    const counts = new Map(Array.from({ length: 100 }, (_, index) => [index, index + 1]));
    const level = heatLevels(counts);

    assert.equal(level(0), 0);
    assert.deepEqual([...new Set([...counts.values()].map(level))].sort(), [1, 2, 3, 4]);
    assert.ok(level(1) <= level(50) && level(50) <= level(100));
  });

  it("copes with a quiet history", () => {
    assert.equal(heatLevels(new Map())(0), 0);
    assert.equal(heatLevels(new Map([[1, 1]]))(1) > 0, true);
  });
});

describe("SVG rendering", () => {
  const commits = Array.from({ length: 400 }, (_, index) =>
    at(new Date((dayNumber("2026-01-03") + (index % 330)) * 86_400_000).toISOString().slice(0, 10), index % 24),
  );

  it("renders a sound, deterministic card at its natural size", () => {
    const svg = renderSvg(buildCalendar(commits, TODAY));

    assertSoundSvg(svg);
    assert.equal(svg, renderSvg(buildCalendar(commits, TODAY)));
    assert.deepEqual(declaredSize(svg), { width: 720, height: 292 });
    assert.match(svg, />Commit activity</);
    assert.match(svg, />Last 12 months</);
  });

  it("states the totals", () => {
    const calendar = buildCalendar(commits, TODAY);
    const svg = renderSvg(calendar);

    assert.match(svg, />400</);
    assert.match(svg, />commits on main</);
    assert.match(svg, new RegExp(`>${calendar.activeDays}<`));
    assert.match(svg, />longest streak</);
    assert.match(svg, />busiest day, /);
  });

  it("draws one dot for every day up to today and none after it", () => {
    const svg = renderSvg(buildCalendar(commits, TODAY));
    const days = dayNumber(TODAY) - windowStart(TODAY) + 1;
    const dots = [
      ...svg.matchAll(
        /<circle cx="([\d.]+)" cy="([\d.]+)" r="(?:1\.1|1\.9|2\.7|3\.5|4\.2)" fill="#(?:3a4880|4f72dc|7b9cf8|b4c8ff|fff0c4)" opacity="[\d.]+"/g,
      ),
    ];

    // Plus five legend swatches.
    assert.equal(dots.length, days + 5);
  });

  it("keeps every dot inside its cell on the grid", () => {
    const svg = renderSvg(buildCalendar(commits, TODAY));
    for (const [, x, y] of svg.matchAll(
      /<circle cx="([\d.]+)" cy="([\d.]+)" r="(?:1\.1|1\.9|2\.7|3\.5|4\.2)" fill="#(?:3a4880|4f72dc|7b9cf8|b4c8ff|fff0c4)"/g,
    )) {
      if (Number(y) < 190) assert.ok(Number(x) >= 56 && Number(x) <= 56 + 53 * 12, `a dot left the grid at ${x},${y}`);
    }
  });

  it("labels months without crowding them", () => {
    const svg = renderSvg(buildCalendar(commits, TODAY));
    const labels = [...svg.matchAll(/<text x="([\d.]+)" y="148" font-size="11" fill="#9aa8d3">([A-Z][a-z]{2})<\/text>/g)];
    const xs = labels.map((match) => Number(match[1]));

    assert.ok(labels.length >= 10 && labels.length <= 13);
    for (let index = 1; index < xs.length; index += 1) assert.ok(xs[index] - xs[index - 1] >= 36, "month labels must not touch");
    assert.ok(xs.at(-1) < 56 + 51 * 12, "no label runs off the right edge");
  });

  it("handles a repository with no recent commits", () => {
    const svg = renderSvg(buildCalendar([], TODAY));

    assertSoundSvg(svg);
    assert.match(svg, />0</);
    assert.doesNotMatch(svg, />busiest day, /);
  });

  it("uses singular wording for one commit and one day", () => {
    const svg = renderSvg(buildCalendar([at("2026-12-05")], TODAY));

    assert.match(svg, />1 day</);
    assert.match(svg, />1 commit</);
  });
});
