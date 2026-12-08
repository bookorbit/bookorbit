import { readFile } from "node:fs/promises";

import { writeFileAtomically } from "../chart-kit/files.mjs";
import { dateFromDayNumber, dayNumber, isIsoDate, utcToday } from "../chart-kit/format.mjs";

const API_ROOT = "https://api.github.com";
const MAX_PAGES = 400;
const PER_PAGE = 100;
const MAX_RELEASE_PAGES = 5;
const REQUEST_TIMEOUT_MS = 30_000;
const MAX_RESPONSE_BYTES = 2_000_000;
const MAX_MONTH_TICKS = 8;
const MAX_RENDERED_POINTS = 180;
const MILESTONE_LADDER = [100, 250, 500, 1000, 2500, 5000, 10_000, 25_000, 50_000, 100_000, 250_000, 500_000, 1_000_000];
const MAX_MILESTONES = 3;
const MIN_MILESTONE_SHARE = 0.08;

export class GitHubApiError extends Error {
  constructor(message, { status, url, headers }) {
    super(message);
    this.name = "GitHubApiError";
    this.status = status;
    this.url = url;
    this.headers = headers;
  }
}

export class HistoryLimitError extends Error {
  constructor(limit) {
    super(`GitHub returned at least ${limit.toLocaleString("en-US")} stargazers, which exceeds the exact-history pagination limit`);
    this.name = "HistoryLimitError";
  }
}

function repositoryApiPath(repository) {
  const match = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/.exec(repository);
  if (!match || [match[1], match[2]].some((segment) => segment === "." || segment === "..")) {
    throw new Error(`Invalid GitHub repository: ${repository}`);
  }
  return `${encodeURIComponent(match[1])}/${encodeURIComponent(match[2])}`;
}

export function normalizeSeries(payload, repository) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("Star history must be a JSON object");
  }
  if (payload.schemaVersion !== 1) {
    throw new Error(`Unsupported star-history schema version: ${payload.schemaVersion}`);
  }
  if (payload.repository !== repository) {
    throw new Error(`Star history belongs to ${payload.repository ?? "an unknown repository"}, not ${repository}`);
  }
  if (!Array.isArray(payload.points) || payload.points.length === 0) {
    throw new Error("Star history must contain at least one point");
  }

  let previousDate;
  const points = payload.points.map((point, index) => {
    if (!point || typeof point !== "object" || Array.isArray(point)) {
      throw new Error(`Point ${index + 1} must be an object`);
    }
    if (!isIsoDate(point.date)) {
      throw new Error(`Point ${index + 1} has an invalid date`);
    }
    if (!Number.isSafeInteger(point.stars) || point.stars < 0) {
      throw new Error(`Point ${index + 1} has an invalid star count`);
    }
    if (previousDate && point.date <= previousDate) {
      throw new Error("Star-history dates must be unique and strictly increasing");
    }
    previousDate = point.date;
    return { date: point.date, stars: point.stars };
  });

  if (payload.updatedAt !== undefined && !isIsoDate(payload.updatedAt)) {
    throw new Error("Star history has an invalid updatedAt date");
  }
  if (payload.lastExactFetch !== undefined && !isIsoDate(payload.lastExactFetch)) {
    throw new Error("Star history has an invalid lastExactFetch date");
  }
  if (payload.source !== "exact" && payload.source !== "snapshot") {
    throw new Error("Star history source must be exact or snapshot");
  }

  return {
    schemaVersion: 1,
    repository,
    updatedAt: payload.updatedAt,
    lastExactFetch: payload.lastExactFetch,
    source: payload.source,
    points,
  };
}

export async function loadSeries(path, repository) {
  try {
    const raw = await readFile(path, "utf8");
    if (!raw.trim()) return undefined;
    return normalizeSeries(JSON.parse(raw), repository);
  } catch (error) {
    if (error?.code === "ENOENT") return undefined;
    if (error instanceof SyntaxError) {
      throw new Error(`${path} is not valid JSON: ${error.message}`);
    }
    throw error;
  }
}

export async function saveSeries(path, series) {
  await writeFileAtomically(path, `${JSON.stringify(series, null, 2)}\n`);
}

async function readJsonResponse(response) {
  const declaredLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_RESPONSE_BYTES) {
    throw new Error(`GitHub response exceeds ${MAX_RESPONSE_BYTES} bytes`);
  }
  if (!response.body) return undefined;

  const reader = response.body.getReader();
  const chunks = [];
  let totalBytes = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    totalBytes += value.byteLength;
    if (totalBytes > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      throw new Error(`GitHub response exceeds ${MAX_RESPONSE_BYTES} bytes`);
    }
    chunks.push(Buffer.from(value));
  }

  const body = Buffer.concat(chunks).toString("utf8");
  try {
    return body ? JSON.parse(body) : undefined;
  } catch {
    return undefined;
  }
}

async function requestJson(url, token, fetchImpl = fetch) {
  const response = await fetchImpl(url, {
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "bookorbit-star-history",
    },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  const payload = await readJsonResponse(response);

  if (!response.ok) {
    const apiMessage = payload && typeof payload.message === "string" ? payload.message : "GitHub returned no message body";
    throw new GitHubApiError(`GitHub API returned ${response.status}: ${apiMessage}`, {
      status: response.status,
      url,
      headers: response.headers,
    });
  }

  return payload;
}

export async function fetchStarDates(repository, token, { fetchImpl = fetch, maxPages = MAX_PAGES, perPage = PER_PAGE } = {}) {
  const dates = [];
  const repositoryPath = repositoryApiPath(repository);

  for (let page = 1; page <= maxPages; page += 1) {
    const url = new URL(`${API_ROOT}/repos/${repositoryPath}/stargazers`);
    url.searchParams.set("per_page", String(perPage));
    url.searchParams.set("page", String(page));

    const response = await fetchImpl(url, {
      headers: {
        Accept: "application/vnd.github.star+json",
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "bookorbit-star-history",
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    const batch = await readJsonResponse(response);

    if (!response.ok) {
      const apiMessage = batch && typeof batch.message === "string" ? batch.message : "GitHub returned no message body";
      throw new GitHubApiError(`GitHub API returned ${response.status}: ${apiMessage}`, {
        status: response.status,
        url: url.toString(),
        headers: response.headers,
      });
    }
    if (!Array.isArray(batch)) {
      throw new Error("GitHub returned an invalid stargazer response");
    }

    for (const entry of batch) {
      const date = entry?.starred_at?.slice(0, 10);
      if (!isIsoDate(date)) {
        throw new Error("GitHub returned a stargazer without a valid starred_at timestamp");
      }
      dates.push(date);
    }

    if (batch.length < perPage) {
      return dates.sort();
    }
  }

  throw new HistoryLimitError(maxPages * perPage);
}

export async function fetchStarCount(repository, token, { fetchImpl = fetch } = {}) {
  const repositoryPath = repositoryApiPath(repository);
  const payload = await requestJson(`${API_ROOT}/repos/${repositoryPath}`, token, fetchImpl);
  if (!Number.isSafeInteger(payload?.stargazers_count) || payload.stargazers_count < 0) {
    throw new Error("GitHub returned an invalid stargazers_count");
  }
  return payload.stargazers_count;
}

export function buildExactSeries(starDates, today) {
  if (!isIsoDate(today)) throw new Error("today must be an ISO date");
  if (starDates.length === 0) throw new Error("GitHub returned no stargazers");

  const points = [];
  let count = 0;

  for (const date of [...starDates].sort()) {
    if (!isIsoDate(date)) throw new Error(`Invalid stargazer date: ${date}`);
    if (date > today) throw new Error(`Stargazer date is in the future: ${date}`);
    count += 1;
    if (points.at(-1)?.date === date) {
      points[points.length - 1] = { date, stars: count };
    } else {
      points.push({ date, stars: count });
    }
  }

  if (points.at(-1).date < today) {
    points.push({ date: today, stars: count });
  }

  return points;
}

export function appendSnapshot(points, date, stars) {
  if (!isIsoDate(date)) throw new Error("Snapshot date must be an ISO date");
  if (!Number.isSafeInteger(stars) || stars < 0) {
    throw new Error("Snapshot count must be a non-negative integer");
  }

  const futurePoint = points.find((point) => point.date > date);
  if (futurePoint) {
    throw new Error(`Stored series contains a future point at ${futurePoint.date}`);
  }

  return [...points.filter((point) => point.date !== date), { date, stars }].sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Keeps the rendered path small enough for a README-sized card. Years of daily
 * history would otherwise ship thousands of curve segments nobody can see.
 */
export function condensePoints(points, limit = MAX_RENDERED_POINTS) {
  if (points.length <= limit) return points;

  const stride = (points.length - 1) / (limit - 1);
  const indexes = new Set();
  for (let index = 0; index < limit; index += 1) {
    indexes.add(Math.round(index * stride));
  }
  indexes.add(points.length - 1);

  return [...indexes].sort((a, b) => a - b).map((index) => points[index]);
}

/** Star count at the end of a date; zero before the first recorded point. */
export function starsOn(points, date) {
  let stars = 0;
  for (const point of points) {
    if (point.date > date) break;
    stars = point.stars;
  }
  return stars;
}

/**
 * A gap between two points means two different things. In the exact region, a
 * missing day is a day with no new stars. Afterwards the series is daily
 * snapshots, so a gap is a missed run and the gain across it is not a single day's.
 */
export function computeGrowth(points, lastExactFetch) {
  const latest = points.at(-1);
  const latestDay = dayNumber(latest.date);
  const gainOver = (days) => latest.stars - starsOn(points, dateFromDayNumber(latestDay - days));
  const isExact = (date) => lastExactFetch !== undefined && date <= lastExactFetch;

  let bestDay;
  for (let index = 0; index < points.length; index += 1) {
    const previous = points[index - 1];
    const point = points[index];
    if (!previous && !isExact(point.date)) continue;
    if (previous && dayNumber(point.date) - dayNumber(previous.date) !== 1 && !isExact(point.date)) continue;

    const gain = point.stars - (previous?.stars ?? 0);
    if (!bestDay || gain > bestDay.gain) bestDay = { date: point.date, gain };
  }

  return { last30: gainOver(30), last7: gainOver(7), bestDay };
}

/**
 * Round numbers worth marking. Early ones are dropped once they sit in the first
 * few percent of the curve, where they would only crowd the axis. When the point
 * that crossed a milestone follows a gap in the snapshots, the day it was reached
 * is unknown, so it is placed linearly between the two points and flagged.
 */
export function pickMilestones(points, lastExactFetch) {
  const latest = points.at(-1).stars;
  const isExact = (date) => lastExactFetch !== undefined && date <= lastExactFetch;

  return MILESTONE_LADDER.filter((value) => value <= latest && value >= latest * MIN_MILESTONE_SHARE)
    .slice(-MAX_MILESTONES)
    .map((value) => {
      const index = points.findIndex((point) => point.stars >= value);
      const point = points[index];
      const previous = points[index - 1];
      const day = dayNumber(point.date);
      const gap = previous ? day - dayNumber(previous.date) : 1;

      if (!previous || gap === 1 || isExact(point.date)) {
        return { value, day, stars: point.stars, estimated: false };
      }

      const share = (value - previous.stars) / (point.stars - previous.stars);
      return { value, day: dayNumber(previous.date) + Math.max(1, Math.round(share * gap)), stars: value, estimated: true };
    });
}

export function buildMonthTicks(firstDate, lastDate) {
  const ticks = [];
  const cursor = new Date(`${firstDate}T00:00:00Z`);
  cursor.setUTCDate(1);
  cursor.setUTCMonth(cursor.getUTCMonth() + 1);
  while (cursor.toISOString().slice(0, 10) <= lastDate) {
    ticks.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCMonth(cursor.getUTCMonth() + 1);
  }

  const stride = Math.max(1, Math.ceil(ticks.length / MAX_MONTH_TICKS));
  return ticks.filter((_, index) => index % stride === 0);
}

export async function fetchReleaseDates(repository, token, { fetchImpl = fetch, maxPages = MAX_RELEASE_PAGES, perPage = PER_PAGE } = {}) {
  const repositoryPath = repositoryApiPath(repository);
  const dates = new Set();

  for (let page = 1; page <= maxPages; page += 1) {
    const url = new URL(`${API_ROOT}/repos/${repositoryPath}/releases`);
    url.searchParams.set("per_page", String(perPage));
    url.searchParams.set("page", String(page));

    const batch = await requestJson(url.toString(), token, fetchImpl);
    if (!Array.isArray(batch)) {
      throw new Error("GitHub returned an invalid release response");
    }

    for (const release of batch) {
      if (release?.draft || release?.prerelease) continue;
      const date = release?.published_at?.slice(0, 10);
      if (isIsoDate(date)) dates.add(date);
    }

    if (batch.length < perPage) break;
  }

  return [...dates].sort();
}

export function describeFallback(error) {
  if (error instanceof GitHubApiError) {
    const remaining = error.headers?.get?.("x-ratelimit-remaining");
    const rateLimit = remaining === "0" ? " Rate limit exhausted." : "";
    return `${error.message}.${rateLimit}`;
  }
  return error.message;
}

export async function updateSeries({ repository, existingSeries, exactToken, metadataToken, today = utcToday(), fetchImpl = fetch }) {
  repositoryApiPath(repository);

  if (exactToken) {
    try {
      const starDates = await fetchStarDates(repository, exactToken, { fetchImpl });
      return {
        schemaVersion: 1,
        repository,
        updatedAt: today,
        lastExactFetch: today,
        source: "exact",
        points: buildExactSeries(starDates, today),
      };
    } catch (error) {
      if (!existingSeries) throw error;
      console.warn(`Exact stargazer history is unavailable. ${describeFallback(error)}`);
    }
  }

  if (!existingSeries) {
    throw new Error("No stored series is available. Provide a bootstrap series or STAR_HISTORY_TOKEN.");
  }
  if (!metadataToken) {
    throw new Error("GITHUB_TOKEN is required to refresh the current star count");
  }

  const count = await fetchStarCount(repository, metadataToken, { fetchImpl });
  return {
    schemaVersion: 1,
    repository,
    updatedAt: today,
    ...(existingSeries.lastExactFetch ? { lastExactFetch: existingSeries.lastExactFetch } : {}),
    source: "snapshot",
    points: appendSnapshot(existingSeries.points, today, count),
  };
}

// Release markers are decoration, so a failed lookup draws the chart without them
// rather than leaving the previously published copy to go stale.
export async function loadReleaseDates(repository, token, fetchImpl = fetch) {
  if (!token) return [];
  try {
    return await fetchReleaseDates(repository, token, { fetchImpl });
  } catch (error) {
    console.warn(`Release markers are unavailable. ${describeFallback(error)}`);
    return [];
  }
}
