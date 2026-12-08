#!/usr/bin/env node

import { rename, unlink, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { dayNumber, formatCount, formatDay, round, utcToday } from "../chart-kit/format.mjs";
import { THEME } from "../chart-kit/theme.mjs";
import { KEEP_CLEAR, chartFrame, circle, header, line, rect, statBand, text } from "../chart-kit/svg.mjs";
import { FLAG_DEFS, renderFlag } from "./flags.mjs";

// The badge feed is a cached snapshot and can lag the project by hours, which
// silently renders a stale chart. Prefer the Crowdin API when a token is
// available and keep the badge feed as the tokenless fallback.
const STATS_URL = "https://badges.awesome-crowdin.com/stats-17791545-912891.json";
const API_BASE = "https://api.crowdin.com/api/v2";
const PROJECT_ID = "912891";
const REQUEST_TIMEOUT_MS = 30_000;
const MAX_RESPONSE_BYTES = 1_000_000;
const SOURCE_LANGUAGE_ID = "en";

const WIDTH = 720;
const PADDING_X = 28;
const CONTENT_WIDTH = WIDTH - PADDING_X * 2;
const STRIP_Y = 140;
const STRIP_GAP = 3;
const COLUMNS_TOP = 190;
const COLUMN_WIDTH = 316;
const COLUMN_X = [PADDING_X, 376];
const ROW_HEIGHT = 24;
const GROUP_HEAD = 32;
const GROUP_GAP = 12;
const FOOTER_PADDING = 24;
const EMPTY_HEIGHT = 160;
const FLAG_SIZE = 16;
const NAME_X = 28;
const BAR_X = 178;
const BAR_WIDTH = 98;
const LABEL_CHAR_WIDTH = 6.6;
const LABEL_MAX_WIDTH = 142;
const COMPACT_FIRST_LINE = 24;
const COMPACT_LINE = 20;
const COMPACT_CHAR_WIDTH = 6.2;
const COMPACT_MAX_WIDTH = 236;
const COMPACT_FLAG_SIZE = 14;
const COMPACT_FLAG_GAP = 5;
const COMPACT_ITEM_GAP = 16;

// Ordered best to worst; the first tier a percentage clears wins. A language at 99% is
// shown as complete: a few untranslated strings is the normal state of a living project.
const TIERS = [
  { label: "Complete", min: 99, color: THEME.green },
  { label: "Almost there", min: 80, color: THEME.blue },
  { label: "In progress", min: 1, color: THEME.violet },
  { label: "Needs translators", min: 0, color: THEME.faint, compact: true },
];

export class CrowdinStatsError extends Error {
  constructor(message, { status, url } = {}) {
    super(message);
    this.name = "CrowdinStatsError";
    this.status = status;
    this.url = url;
  }
}

export function parseArguments(argv) {
  const options = {
    outputPath: "translation-progress.svg",
    statsUrl: STATS_URL,
    projectId: PROJECT_ID,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    const value = argv[index + 1];

    if (!["--out", "--url", "--project"].includes(flag)) {
      throw new Error(`Unknown argument: ${flag}`);
    }
    if (!value) {
      throw new Error(`Missing value for ${flag}`);
    }

    if (flag === "--out") options.outputPath = value;
    if (flag === "--url") options.statsUrl = value;
    if (flag === "--project") options.projectId = value;
    index += 1;
  }

  return options;
}

async function readJsonResponse(response, url) {
  const declaredLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_RESPONSE_BYTES) {
    throw new CrowdinStatsError(`Crowdin response exceeds ${MAX_RESPONSE_BYTES} bytes`, { url });
  }
  if (!response.body) {
    throw new CrowdinStatsError("Crowdin response has no body", { url });
  }

  const reader = response.body.getReader();
  const chunks = [];
  let totalBytes = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    totalBytes += value.byteLength;
    if (totalBytes > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      throw new CrowdinStatsError(`Crowdin response exceeds ${MAX_RESPONSE_BYTES} bytes`, { url });
    }
    chunks.push(Buffer.from(value));
  }

  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new CrowdinStatsError("Crowdin response is not valid JSON", { url });
  }
}

export async function fetchCrowdinStats(url = STATS_URL, fetchImpl = fetch) {
  const response = await fetchImpl(url, {
    headers: { "User-Agent": "bookorbit-crowdin-stats" },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new CrowdinStatsError(`Failed to fetch Crowdin stats: HTTP ${response.status}`, {
      status: response.status,
      url,
    });
  }

  const json = await readJsonResponse(response, url);
  if (!json || !Array.isArray(json.progress)) {
    throw new CrowdinStatsError("Invalid Crowdin stats response format", { url });
  }

  return json;
}

export async function fetchCrowdinApiProgress(token, { projectId = PROJECT_ID, fetchImpl = fetch } = {}) {
  const url = `${API_BASE}/projects/${projectId}/languages/progress?limit=500`;
  const response = await fetchImpl(url, {
    headers: { Authorization: `Bearer ${token}`, "User-Agent": "bookorbit-crowdin-stats" },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new CrowdinStatsError(`Failed to fetch Crowdin progress: HTTP ${response.status}`, {
      status: response.status,
      url,
    });
  }

  const json = await readJsonResponse(response, url);
  if (!json || !Array.isArray(json.data)) {
    throw new CrowdinStatsError("Invalid Crowdin progress response format", { url });
  }

  // Present the API payload in the same shape as the badge feed so the rest of
  // the generator does not care which source produced it.
  return { progress: json.data };
}

export async function fetchStats({ token, statsUrl = STATS_URL, projectId = PROJECT_ID, fetchImpl = fetch } = {}) {
  if (token) {
    return { stats: await fetchCrowdinApiProgress(token, { projectId, fetchImpl }), source: "Crowdin API" };
  }
  return { stats: await fetchCrowdinStats(statsUrl, fetchImpl), source: "cached badge feed" };
}

// English is the source language, not a translation, so it is read for its string
// count but never drawn or averaged.
const DISPLAY_NAME_OVERRIDES = new Map([
  ["zh-CN", "Chinese (Simplified)"],
  ["zh-TW", "Chinese (Traditional)"],
  ["pt-BR", "Portuguese (BR)"],
]);

const englishNames = new Intl.DisplayNames(["en"], { type: "language" });

function intlName(languageId) {
  try {
    return englishNames.of(languageId);
  } catch {
    return undefined;
  }
}

// The badge feed names regional variants "Portuguese, Brazilian"; a bracket reads better on a card.
function displayName(languageId, apiName) {
  const override = DISPLAY_NAME_OVERRIDES.get(languageId);
  if (override) return override;
  const name = apiName || intlName(languageId) || languageId;
  return name.replace(/^([^,(]+),\s*(.+)$/, "$1 ($2)");
}

function toPercent(value) {
  const parsed = Number.parseInt(String(value).replace("%", ""), 10);
  if (!Number.isFinite(parsed)) return 0;
  return Math.min(100, Math.max(0, parsed));
}

function toCount(value) {
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

export function extractLanguages(statsData) {
  const targets = [];
  let source;

  for (const entry of statsData?.progress ?? []) {
    const data = entry?.data;
    const languageId = data?.languageId;
    if (!languageId) continue;

    const language = {
      id: languageId,
      name: displayName(languageId, data.language?.name),
      totalStrings: toCount(data.phrases?.total),
      translatedStrings: toCount(data.phrases?.translated),
    };

    if (languageId === SOURCE_LANGUAGE_ID) {
      source = { ...language, percent: 100, isSource: true };
      continue;
    }

    targets.push({ ...language, percent: toPercent(data.translationProgress), isSource: false });
  }

  targets.sort((a, b) => b.percent - a.percent || a.name.localeCompare(b.name, "en"));

  return source ? [source, ...targets] : targets;
}

function averagePercent(targets) {
  if (targets.length === 0) return 0;
  return Math.round(targets.reduce((sum, language) => sum + language.percent, 0) / targets.length);
}

export function tierOf(percent) {
  return TIERS.findIndex((tier) => percent >= tier.min);
}

function truncate(name) {
  const limit = Math.floor(LABEL_MAX_WIDTH / LABEL_CHAR_WIDTH);
  return name.length > limit ? `${name.slice(0, limit - 1).trimEnd()}…` : name;
}

// Languages that cannot share a line with the "Help wanted" label wrap onto further lines.
// Each carries its offset along the line, since the flag and the name are drawn separately.
export function wrapLanguages(languages, maxWidth) {
  const lines = [];
  let current = [];
  let used = 0;
  for (const language of languages) {
    const name = truncate(language.name);
    const width = COMPACT_FLAG_SIZE + COMPACT_FLAG_GAP + name.length * COMPACT_CHAR_WIDTH;
    if (current.length && used + COMPACT_ITEM_GAP + width > maxWidth) {
      lines.push(current);
      current = [];
      used = 0;
    }
    const offset = current.length ? used + COMPACT_ITEM_GAP : 0;
    current.push({ language, name, offset });
    used = offset + width;
  }
  if (current.length) lines.push(current);
  return lines;
}

function buildGroups(targets) {
  return TIERS.map((tier, index) => {
    const items = targets.filter((language) => tierOf(language.percent) === index);
    const lines = tier.compact ? wrapLanguages(items, COMPACT_MAX_WIDTH) : [];
    const body = tier.compact ? COMPACT_FIRST_LINE + (lines.length - 1) * COMPACT_LINE : items.length * ROW_HEIGHT;
    return { ...tier, index, items, lines, height: items.length ? GROUP_HEAD + body + GROUP_GAP : 0 };
  }).filter((group) => group.items.length > 0);
}

// Tiers keep their order within a column. With at most four of them, trying every split
// is cheap and finds the one that makes the two columns closest in height.
export function computeLayout(targets) {
  const groups = buildGroups(targets);
  let best;

  for (let mask = 0; mask < 2 ** groups.length; mask += 1) {
    const columns = [[], []];
    groups.forEach((group, index) => columns[(mask >> index) & 1].push(group));
    const heights = columns.map((column) => column.reduce((sum, group) => sum + group.height, 0));
    const cost = Math.max(...heights);
    if (!best || cost < best.cost) best = { cost, columns, heights };
  }

  return {
    columns: best?.columns ?? [[], []],
    height: groups.length ? COLUMNS_TOP + best.cost + FOOTER_PADDING : EMPTY_HEIGHT,
  };
}

function renderRow(language, group, x, y) {
  const trackY = y - 4;
  const headX = x + BAR_X + (BAR_WIDTH * language.percent) / 100;
  return (
    renderFlag(language.id, x + FLAG_SIZE / 2, y - 4.5, FLAG_SIZE, { edge: THEME.text, fill: THEME.grid }) +
    text(x + NAME_X, y, truncate(language.name), { size: 13 }) +
    `<line x1="${x + BAR_X}" y1="${trackY}" x2="${x + BAR_X + BAR_WIDTH}" y2="${trackY}" stroke="${THEME.faint}" stroke-opacity=".7" stroke-width="2" stroke-linecap="round" stroke-dasharray="0.1 5"/>` +
    `<line x1="${x + BAR_X}" y1="${trackY}" x2="${round(headX)}" y2="${trackY}" stroke="${group.color}" stroke-width="2.4" stroke-linecap="round"/>` +
    circle(headX, trackY, 6.5, group.color, 'opacity=".2"') +
    circle(headX, trackY, 3.2, group.color) +
    text(x + COLUMN_WIDTH, y, `${language.percent}%`, { size: 12.5, weight: 600, anchor: "end" })
  );
}

function renderGroup(group, x, top) {
  let y = top;
  let markup =
    circle(x + 4, y - 4, 7, group.color, 'opacity=".18"') +
    circle(x + 4, y - 4, 3, group.color) +
    text(x + 16, y, group.label, { size: 12, weight: 600 }) +
    text(x + COLUMN_WIDTH, y, String(group.items.length), { size: 12, fill: THEME.muted, anchor: "end" }) +
    line(x, y + 9, x + COLUMN_WIDTH, y + 9, THEME.grid);
  y += GROUP_HEAD;

  if (group.compact) {
    group.lines.forEach((line, index) => {
      const baseline = y + index * COMPACT_LINE;
      for (const { language, name, offset } of line) {
        markup += renderFlag(language.id, x + offset + COMPACT_FLAG_SIZE / 2, baseline - 4.5, COMPACT_FLAG_SIZE, {
          edge: THEME.text,
          fill: THEME.grid,
        });
        markup += text(x + offset + COMPACT_FLAG_SIZE + COMPACT_FLAG_GAP, baseline, name, { size: 13 });
      }
    });
    return markup + text(x + COLUMN_WIDTH, y, "Help wanted", { size: 12, fill: THEME.gold, anchor: "end" });
  }

  for (const language of group.items) {
    markup += renderRow(language, group, x, y);
    y += ROW_HEIGHT;
  }
  return markup;
}

function renderSummaryStrip(groups) {
  const total = groups.reduce((sum, group) => sum + group.items.length, 0);
  const unit = (CONTENT_WIDTH - STRIP_GAP * (groups.length - 1)) / total;
  let x = PADDING_X;
  let segments = "";
  for (const group of groups) {
    const width = unit * group.items.length;
    segments += rect(x, STRIP_Y, width, 7, { radius: 3.5, fill: group.color });
    x += width + STRIP_GAP;
  }
  return `<g opacity=".45" filter="url(#glowSm)">${segments}</g>${segments}`;
}

export function generateSvg(statsData, { updatedAt = utcToday() } = {}) {
  const languages = extractLanguages(statsData);
  const targets = languages.filter((language) => !language.isSource);
  const totalStrings = Math.max(0, ...languages.map((language) => language.totalStrings));
  const average = averagePercent(targets);
  const updatedLabel = `Updated ${formatDay(dayNumber(updatedAt), { year: true })}`;
  const layout = computeLayout(targets);
  const description = targets.length
    ? `Translation progress for ${targets.length} ${targets.length === 1 ? "language" : "languages"}, ${average}% on average.`
    : "No translation data is available.";

  let body = header(WIDTH, "Translations", "Crowdin");

  if (targets.length === 0) {
    body += text(PADDING_X, 100, "No translation data", { size: 16, weight: 600 });
    body += text(PADDING_X, 122, "Crowdin returned no target languages.", { size: 12, fill: THEME.muted });
    return chartFrame({
      width: WIDTH,
      height: EMPTY_HEIGHT,
      title: "BookOrbit translation progress",
      description,
      body,
      seed: 9,
      keepClear: [...KEEP_CLEAR.header, [20, 76, 400, 60]],
    });
  }

  const blocks = [];
  if (totalStrings > 0) blocks.push([220, formatCount(totalStrings), "interface strings"]);
  blocks.push([352, String(targets.filter((language) => language.percent >= 80).length), "languages at 80% or more"]);
  body += statBand(`${average}%`, `${targets.length}-language average`, blocks);

  body += renderSummaryStrip(layout.columns.flat().sort((a, b) => a.index - b.index));
  layout.columns.forEach((column, index) => {
    let top = COLUMNS_TOP;
    for (const group of column) {
      body += renderGroup(group, COLUMN_X[index], top);
      top += group.height;
    }
  });

  const { height } = layout;
  body += line(PADDING_X, height - 40, WIDTH - PADDING_X, height - 40, THEME.grid);
  body += text(PADDING_X, height - 20, updatedLabel, { size: 11, fill: THEME.muted });
  body += text(WIDTH - PADDING_X, height - 20, "Help translate on Crowdin", { size: 12, weight: 600, fill: THEME.blueHi, anchor: "end" });

  return chartFrame({
    width: WIDTH,
    height,
    title: "BookOrbit translation progress",
    description,
    body,
    defs: FLAG_DEFS,
    seed: 9,
    orbits: [{ cx: 650, cy: 70, rx: 160, ry: 46, rotate: -12, planetAt: [560, 114] }],
    keepClear: [
      ...KEEP_CLEAR.statBand,
      ...KEEP_CLEAR.header,
      [20, 132, 680, 24],
      [20, 168, 340, height - 220],
      [368, 168, 340, height - 220],
      [20, height - 46, 680, 40],
    ],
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

export async function run(argv = process.argv.slice(2)) {
  const options = parseArguments(argv);
  const { stats, source } = await fetchStats({
    token: process.env.CROWDIN_TOKEN,
    statsUrl: options.statsUrl,
    projectId: options.projectId,
  });
  const svg = generateSvg(stats);
  const resolvedPath = resolve(process.cwd(), options.outputPath);
  await writeFileAtomically(resolvedPath, svg);

  console.log(`Wrote ${resolvedPath} with ${extractLanguages(stats).length} languages from the ${source}`);
  if (!process.env.CROWDIN_TOKEN) {
    console.warn("CROWDIN_TOKEN is not set, so these numbers may lag the project. Set it to read live progress.");
  }
}

const entryPath = process.argv[1] ? resolve(process.argv[1]) : undefined;
if (entryPath === fileURLToPath(import.meta.url)) {
  run().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
