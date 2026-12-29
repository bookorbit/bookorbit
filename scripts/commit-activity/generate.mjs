#!/usr/bin/env node

import { execFile } from "node:child_process";
import { rename, unlink, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { dateFromDayNumber, formatCount, formatDay, formatMonth, utcToday, dayNumber, weekStart } from "../chart-kit/format.mjs";
import { HEAT, THEME } from "../chart-kit/theme.mjs";
import { KEEP_CLEAR, chartFrame, circle, header, statBand, text } from "../chart-kit/svg.mjs";

const run = promisify(execFile);

const WEEKS = 53;
const WIDTH = 720;
const HEIGHT = 292;
const PITCH = 12;
const GRID_X = 56;
const GRID_Y = 158;
const MAX_GIT_OUTPUT_BYTES = 32 * 1024 * 1024;
const GIT_TIMEOUT_MS = 60_000;
const BRANCH_LABEL = "main";

export function parseArguments(argv) {
  const options = { outputPath: "commit-activity.svg", ref: "HEAD", repositoryPath: "." };

  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    const value = argv[index + 1];

    if (!["--out", "--ref", "--repo"].includes(flag)) {
      throw new Error(`Unknown argument: ${flag}`);
    }
    if (!value) {
      throw new Error(`Missing value for ${flag}`);
    }

    if (flag === "--out") options.outputPath = value;
    if (flag === "--ref") options.ref = value;
    if (flag === "--repo") options.repositoryPath = value;
    index += 1;
  }

  return options;
}

export function windowStart(today) {
  return weekStart(dayNumber(today)) - (WEEKS - 1) * 7;
}

// Only commit times are read: no names, no emails, nothing that identifies a person.
export async function readCommitTimestamps({ ref = "HEAD", repositoryPath = ".", today = utcToday(), execImpl = run } = {}) {
  if (!/^[A-Za-z0-9_][A-Za-z0-9._/-]*$/.test(ref)) {
    throw new Error(`Invalid git ref: ${ref}`);
  }

  const since = `${dateFromDayNumber(windowStart(today))}T00:00:00Z`;
  const { stdout } = await execImpl("git", ["-C", repositoryPath, "log", ref, `--since=${since}`, "--format=%at", "--"], {
    maxBuffer: MAX_GIT_OUTPUT_BYTES,
    timeout: GIT_TIMEOUT_MS,
  });

  return parseTimestamps(stdout);
}

export function parseTimestamps(output) {
  const timestamps = [];
  for (const line of output.split("\n")) {
    if (!/^\d{1,12}$/.test(line.trim())) continue;
    timestamps.push(Number(line));
  }
  return timestamps;
}

/**
 * Counts commits per UTC day across the last 53 whole weeks, ending today. Commits dated in the
 * future (a skewed clock) are ignored rather than stretching the chart.
 */
export function buildCalendar(timestamps, today) {
  const first = windowStart(today);
  const last = dayNumber(today);
  const counts = new Map();

  for (const timestamp of timestamps) {
    const day = Math.floor(timestamp / 86_400);
    if (day < first || day > last) continue;
    counts.set(day, (counts.get(day) ?? 0) + 1);
  }

  let streak = 0;
  let longestStreak = 0;
  let busiest = { day: first, count: 0 };
  for (let day = first; day <= last; day += 1) {
    const count = counts.get(day) ?? 0;
    streak = count > 0 ? streak + 1 : 0;
    longestStreak = Math.max(longestStreak, streak);
    if (count > busiest.count) busiest = { day, count };
  }

  return {
    first,
    last,
    counts,
    total: [...counts.values()].reduce((sum, count) => sum + count, 0),
    activeDays: counts.size,
    longestStreak,
    busiest,
  };
}

/**
 * Brightness is relative to the repository's own rhythm: quantiles of its active days, so a quiet
 * project and a busy one both use the full range.
 */
export function heatLevels(counts) {
  const active = [...counts.values()].sort((a, b) => a - b);
  if (active.length === 0) return () => 0;

  const at = (share) => active[Math.min(active.length - 1, Math.floor(active.length * share))];
  const cuts = [at(0.3), at(0.6), at(0.85)];
  return (count) => (count === 0 ? 0 : count <= cuts[0] ? 1 : count <= cuts[1] ? 2 : count <= cuts[2] ? 3 : 4);
}

export function renderSvg(calendar) {
  const level = heatLevels(calendar.counts);
  const plural = (count) => (count === 1 ? "commit" : "commits");

  let body = header(WIDTH, "Commit activity", "Last 12 months");
  body += statBand(formatCount(calendar.total), `commits on ${BRANCH_LABEL}`, [
    [220, `${calendar.longestStreak} ${calendar.longestStreak === 1 ? "day" : "days"}`, "longest streak"],
    [352, String(calendar.activeDays), "active days"],
    ...(calendar.busiest.count > 0
      ? [[472, `${calendar.busiest.count} ${plural(calendar.busiest.count)}`, `busiest day, ${formatDay(calendar.busiest.day)}`]]
      : []),
  ]);

  let halos = "";
  let dots = "";
  let lastLabelColumn = -9;

  for (let column = 0; column < WEEKS; column += 1) {
    const weekFirst = calendar.first + column * 7;
    const month = new Date(weekFirst * 86_400_000).getUTCMonth();
    const previous = column ? new Date((weekFirst - 7) * 86_400_000).getUTCMonth() : -1;
    // A label needs room: not within three columns of the last one, nor over the final few columns.
    if (month !== previous && column - lastLabelColumn >= 3 && column < WEEKS - 2) {
      body += text(GRID_X + column * PITCH, GRID_Y - 10, formatMonth(weekFirst), { size: 11, fill: THEME.muted });
      lastLabelColumn = column;
    }

    for (let row = 0; row < 7; row += 1) {
      const day = weekFirst + row;
      if (day > calendar.last) continue;

      const count = calendar.counts.get(day) ?? 0;
      const brightness = level(count);
      const x = GRID_X + column * PITCH + 5;
      const y = GRID_Y + row * PITCH + 5;

      if (brightness >= 3) halos += circle(x, y, HEAT.radius[brightness] + 2.6, HEAT.fill[brightness], `opacity="${brightness === 4 ? 0.2 : 0.12}"`);
      dots += circle(x, y, HEAT.radius[brightness], HEAT.fill[brightness], `opacity="${HEAT.opacity[brightness]}"`);
    }
  }

  body += `<g filter="url(#glowSm)">${halos}</g>${dots}`;
  ["Mon", "Wed", "Fri"].forEach((name, index) => {
    body += text(28, GRID_Y + index * 2 * PITCH + 9, name, { size: 10.5, fill: THEME.faint });
  });

  const legendY = GRID_Y + 7 * PITCH + 28;
  body += text(28, legendY + 4, `One dot per day on ${BRANCH_LABEL}. Brighter and larger means more commits.`, { size: 11, fill: THEME.muted });
  body += text(WIDTH - 28, legendY + 4, "More", { size: 11, fill: THEME.muted, anchor: "end" });
  for (let step = 0; step < 5; step += 1) {
    body += circle(WIDTH - 28 - 40 - (4 - step) * 16, legendY, HEAT.radius[step], HEAT.fill[step], `opacity="${HEAT.opacity[step]}"`);
  }
  body += text(WIDTH - 28 - 40 - 4 * 16 - 14, legendY + 4, "Less", { size: 11, fill: THEME.muted, anchor: "end" });

  return chartFrame({
    width: WIDTH,
    height: HEIGHT,
    title: "BookOrbit commit activity",
    description: `${formatCount(calendar.total)} commits on ${BRANCH_LABEL} in the last 12 months across ${calendar.activeDays} active days.`,
    body,
    seed: 33,
    orbits: [{ cx: 650, cy: 104, rx: 150, ry: 40, rotate: -10, planetAt: [650, 134] }],
    keepClear: [...KEEP_CLEAR.statBand, ...KEEP_CLEAR.header, [20, GRID_Y - 22, 680, 7 * PITCH + 26], [20, legendY - 14, 680, 24]],
  });
}

async function writeFileAtomically(path, contents) {
  const temporaryPath = `${path}.${process.pid}.tmp`;
  try {
    await writeFile(temporaryPath, contents, "utf8");
    await rename(temporaryPath, path);
  } catch (error) {
    await unlink(temporaryPath).catch(() => {});
    throw error;
  }
}

export async function main(argv = process.argv.slice(2)) {
  const options = parseArguments(argv);
  const today = utcToday();
  const timestamps = await readCommitTimestamps({ ref: options.ref, repositoryPath: options.repositoryPath, today });
  const calendar = buildCalendar(timestamps, today);

  await writeFileAtomically(options.outputPath, renderSvg(calendar));
  console.log(`Wrote ${options.outputPath} with ${formatCount(calendar.total)} commits across ${calendar.activeDays} active days`);
}

const entryPath = process.argv[1] ? resolve(process.argv[1]) : undefined;
if (entryPath === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
