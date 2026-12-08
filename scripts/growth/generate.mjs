#!/usr/bin/env node

import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { writeFileAtomically } from "../chart-kit/files.mjs";
import { formatCount, utcToday } from "../chart-kit/format.mjs";
import * as pulls from "./pulls.mjs";
import { renderSvg } from "./render.mjs";
import * as stars from "./stars.mjs";

const DEFAULT_REPOSITORY = "bookorbit/bookorbit";
const FLAGS = {
  "--repo": "repository",
  "--package": "packageName",
  "--stars": "starsPath",
  "--pulls": "pullsPath",
  "--bootstrap": "bootstrapPath",
  "--out": "outputPath",
};

export function parseArguments(argv) {
  const options = {
    repository: process.env.GITHUB_REPOSITORY || DEFAULT_REPOSITORY,
    packageName: undefined,
    starsPath: "star-history.json",
    pullsPath: "container-pulls.json",
    bootstrapPath: undefined,
    outputPath: "growth.svg",
  };

  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index];
    const value = argv[index + 1];

    if (!Object.hasOwn(FLAGS, flag)) {
      throw new Error(`Unknown argument: ${flag}`);
    }
    if (!value) {
      throw new Error(`Missing value for ${flag}`);
    }
    options[FLAGS[flag]] = value;
  }

  return options;
}

// The pull count comes from a third-party feed and the card is mostly about stars, so an outage there degrades the
// dock rather than stopping the card. The stored history is never overwritten by a failed run, and a history that
// cannot be read is left untouched so it is not replaced by a fresh one.
async function refreshPulls(options, target, { today, fetchImpl }) {
  let existing;
  try {
    existing = await pulls.loadSeries(options.pullsPath, target.image);
  } catch (error) {
    return { failure: error, writable: false };
  }

  try {
    const series = await pulls.updateSeries({ ...target, existingSeries: existing, today, fetchImpl });
    return { series, writable: true };
  } catch (error) {
    return { series: existing, failure: error, writable: false };
  }
}

async function refreshStars(options, { env, today, fetchImpl }) {
  const storedSeries = await stars.loadSeries(options.starsPath, options.repository);
  const bootstrapSeries = storedSeries || !options.bootstrapPath ? undefined : await stars.loadSeries(options.bootstrapPath, options.repository);
  const metadataToken = env.GITHUB_TOKEN || env.STAR_HISTORY_TOKEN;

  const series = await stars.updateSeries({
    repository: options.repository,
    existingSeries: storedSeries || bootstrapSeries,
    exactToken: env.STAR_HISTORY_TOKEN,
    metadataToken,
    today,
    fetchImpl,
  });
  return { series, releases: await stars.loadReleaseDates(options.repository, metadataToken, fetchImpl) };
}

export async function run(argv = process.argv.slice(2), { env = process.env, today = utcToday(), fetchImpl = fetch } = {}) {
  const options = parseArguments(argv);
  const target = pulls.parseRepository(options.repository, options.packageName);

  // The pull snapshot is taken first and kept even if the star refresh fails: a missed day cannot be recovered later.
  const pullResult = await refreshPulls(options, target, { today, fetchImpl });
  if (pullResult.writable) await pulls.saveSeries(options.pullsPath, pullResult.series);

  const { series, releases } = await refreshStars(options, { env, today, fetchImpl });
  const svg = renderSvg({ stars: series, pulls: pullResult.series, releases });
  await stars.saveSeries(options.starsPath, series);
  await writeFileAtomically(options.outputPath, svg);

  const pullCount = pullResult.series ? `${formatCount(pullResult.series.points.at(-1).pulls)} pulls` : "no pull count";
  console.log(`Wrote ${options.outputPath} with ${formatCount(series.points.at(-1).stars)} stars (${series.source}) and ${pullCount}`);

  if (pullResult.failure) {
    console.warn(`Container pulls are unavailable. ${pullResult.failure.message}`);
  }
  return { degraded: Boolean(pullResult.failure) };
}

const entryPath = process.argv[1] ? resolve(process.argv[1]) : undefined;
if (entryPath === fileURLToPath(import.meta.url)) {
  run()
    .then(({ degraded }) => {
      if (degraded) process.exitCode = 1;
    })
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
}
