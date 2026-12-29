import { readFile } from "node:fs/promises";

import { writeFileAtomically } from "../chart-kit/files.mjs";
import { dayNumber, isIsoDate, utcToday } from "../chart-kit/format.mjs";

// GitHub exposes no API for container download counts. This public service reads them from the package page,
// and the README badge already depends on it.
const BADGE_ROOT = "https://ghcr-badge.elias.eu.org/api";
const REQUEST_TIMEOUT_MS = 30_000;
const MAX_RESPONSE_BYTES = 100_000;
const STALE_BASE_DAYS = 2;

export class PullCountError extends Error {
  constructor(message, { status, url } = {}) {
    super(message);
    this.name = "PullCountError";
    this.status = status;
    this.url = url;
  }
}

export function parseRepository(repository, packageName) {
  const match = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/.exec(repository);
  if (!match || [match[1], match[2]].some((segment) => segment === "." || segment === "..")) {
    throw new Error(`Invalid GitHub repository: ${repository}`);
  }

  const name = packageName ?? match[2];
  if (!/^[A-Za-z0-9_.-]+$/.test(name) || name === "." || name === "..") {
    throw new Error(`Invalid package name: ${name}`);
  }

  return { owner: match[1], repo: match[2], packageName: name, image: `ghcr.io/${match[1]}/${name}` };
}

export function normalizeSeries(payload, image) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("Container pull history must be a JSON object");
  }
  if (payload.schemaVersion !== 1) {
    throw new Error(`Unsupported container-pulls schema version: ${payload.schemaVersion}`);
  }
  if (payload.image !== image) {
    throw new Error(`Container pull history belongs to ${payload.image ?? "an unknown image"}, not ${image}`);
  }
  if (!Array.isArray(payload.points) || payload.points.length === 0) {
    throw new Error("Container pull history must contain at least one point");
  }

  let previousDate;
  const points = payload.points.map((point, index) => {
    if (!point || typeof point !== "object" || Array.isArray(point)) {
      throw new Error(`Point ${index + 1} must be an object`);
    }
    if (!isIsoDate(point.date)) {
      throw new Error(`Point ${index + 1} has an invalid date`);
    }
    if (!Number.isSafeInteger(point.pulls) || point.pulls < 0) {
      throw new Error(`Point ${index + 1} has an invalid pull count`);
    }
    if (previousDate && point.date <= previousDate) {
      throw new Error("Container-pull dates must be unique and strictly increasing");
    }
    previousDate = point.date;
    return { date: point.date, pulls: point.pulls };
  });

  return { schemaVersion: 1, image, updatedAt: points.at(-1).date, points };
}

export async function loadSeries(path, image) {
  try {
    const raw = await readFile(path, "utf8");
    if (!raw.trim()) return undefined;
    return normalizeSeries(JSON.parse(raw), image);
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

export function appendSnapshot(points, date, pulls) {
  if (!isIsoDate(date)) throw new Error("Snapshot date must be an ISO date");
  if (!Number.isSafeInteger(pulls) || pulls < 0) throw new Error("Snapshot count must be a non-negative integer");

  const future = points.find((point) => point.date > date);
  if (future) throw new Error(`Stored history contains a future point at ${future.date}`);

  return [...points.filter((point) => point.date !== date), { date, pulls }].sort((a, b) => a.date.localeCompare(b.date));
}

async function readBoundedJson(response, url) {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) {
    throw new PullCountError(`Response exceeds ${MAX_RESPONSE_BYTES} bytes`, { url });
  }
  if (!response.body) throw new PullCountError("Response has no body", { url });

  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      throw new PullCountError(`Response exceeds ${MAX_RESPONSE_BYTES} bytes`, { url });
    }
    chunks.push(Buffer.from(value));
  }

  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new PullCountError("Response is not valid JSON", { url });
  }
}

export async function fetchPullCount({ owner, repo, packageName }, { fetchImpl = fetch } = {}) {
  const url = `${BADGE_ROOT}/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(packageName)}`;
  const response = await fetchImpl(url, {
    headers: { Accept: "application/json", "User-Agent": "bookorbit-container-pulls" },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new PullCountError(`Failed to fetch the pull count: HTTP ${response.status}`, { status: response.status, url });
  }

  const payload = await readBoundedJson(response, url);
  if (payload?.success === false || !Number.isSafeInteger(payload?.downloadCountRaw) || payload.downloadCountRaw < 0) {
    throw new PullCountError("The pull count service returned no usable count", { url });
  }

  return payload.downloadCountRaw;
}

/**
 * The pull count is live, but the pace comes from stored daily snapshots, so it appears only once the history can
 * honestly support it. A base point more than two days stale is not trusted.
 */
export function computeStats(points) {
  const latest = points.at(-1);
  const latestDay = dayNumber(latest.date);

  let base;
  for (const point of points) {
    const pointDay = dayNumber(point.date);
    if (pointDay > latestDay - 7) break;
    base = { pulls: point.pulls, day: pointDay };
  }

  const last7 = base && latestDay - 7 - base.day <= STALE_BASE_DAYS ? Math.max(0, latest.pulls - base.pulls) : undefined;
  return {
    total: latest.pulls,
    latestDay,
    last7,
    perDay: last7 === undefined ? undefined : last7 / 7,
  };
}

// The next round number above the total, at the total's own magnitude.
export function nextMilestone(total) {
  // Below ten pulls a "next milestone" of 4 or 7 would read as noise, so the smallest goal is ten.
  const step = Math.max(10, 10 ** Math.floor(Math.log10(Math.max(1, total))));
  const next = (Math.floor(total / step) + 1) * step;
  return { step, next, previous: next - step, progress: (total - (next - step)) / step };
}

// A small package is pulled a few times a day, not a few times a minute, so the unit follows the pace.
export function describeRate(perDay) {
  if (!(perDay > 0)) return undefined;

  const units = [
    { name: "minute", value: perDay / 1440 },
    { name: "hour", value: perDay / 24 },
    { name: "day", value: perDay },
    { name: "week", value: perDay * 7 },
  ];
  const found = units.find((unit) => unit.value >= 1);
  if (!found) return undefined;
  const { name, value } = found;
  const figure = value >= 10 ? String(Math.round(value)) : value.toFixed(1).replace(/\.0$/, "");
  return { figure, label: `${figure === "1" ? "pull" : "pulls"} every ${name}` };
}

export async function updateSeries({ image, owner, repo, packageName, existingSeries, today = utcToday(), fetchImpl = fetch }) {
  const pulls = await fetchPullCount({ owner, repo, packageName }, { fetchImpl });
  const points = appendSnapshot(existingSeries?.points ?? [], today, pulls);
  return { schemaVersion: 1, image, updatedAt: today, points };
}
