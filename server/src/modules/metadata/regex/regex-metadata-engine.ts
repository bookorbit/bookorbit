import type { RegexMetadataConfig, RegexMetadataDiagnostic, RegexMetadataFields, RegexMetadataPreview, SeriesUnit } from '@bookorbit/types';
import { isPublishedDateKey, parsePublishedYear } from '../../../common/utils/published-date.utils';

export interface RegexMetadataTask {
  config: RegexMetadataConfig;
  inputPath?: string;
}

/** The engine hands the `issue` group on as text: reading it needs the shared package, which a worker cannot load. */
export type RegexEngineFields = RegexMetadataFields & { issuePath?: string };

export interface RegexMetadataWorkerMessage {
  result: RegexMetadataPreview | 'ready';
  cpuUsage?: NodeJS.CpuUsage;
}

/**
 * Shared-package values the worker needs. A worker thread resolves packages without the aliases the
 * server process runs under, so it must not import values from @bookorbit/types itself; the
 * service hands them over when it spawns the worker.
 */
export interface RegexMetadataWorkerData {
  groups: readonly string[];
  seriesIndexPattern: RegExp;
  seriesIndexMaxLength: number;
  /** `SERIES_UNIT_MARKERS`, keyed the way `seriesUnitMarkerKey` keys them. */
  seriesUnitMarkers: ReadonlyMap<string, SeriesUnit>;
}

interface CompiledRules {
  key: string;
  compiled: RegExp[];
  diagnostics: RegexMetadataDiagnostic[];
}

// A scan sends the same rules for every book, so the worker keeps the last compiled set.
let lastCompiled: CompiledRules | undefined;

function compileRules(config: RegexMetadataConfig, shared: RegexMetadataWorkerData): CompiledRules {
  const key = JSON.stringify(config.rules.map(({ pattern, flags }) => [pattern, flags]));
  if (lastCompiled?.key === key) return lastCompiled;
  const compiled: RegExp[] = [];
  const diagnostics: RegexMetadataDiagnostic[] = [];
  for (const [ruleIndex, rule] of config.rules.entries()) {
    try {
      const pattern = rule.pattern.normalize('NFC');
      const regex = new RegExp(pattern, rule.flags);
      // The empty first alternative exposes group names without executing the user's pattern.
      const groups = Object.keys(new RegExp(`|(?:${pattern})`, rule.flags).exec('')?.groups ?? {});
      if (!groups.some((group) => shared.groups.includes(group))) {
        diagnostics.push({ code: 'missing_group', ruleIndex });
      }
      if (groups.includes('author') && groups.includes('authors')) {
        diagnostics.push({ code: 'conflicting_authors', ruleIndex });
      }
      compiled.push(regex);
    } catch {
      diagnostics.push({ code: 'invalid_pattern', ruleIndex });
    }
  }
  lastCompiled = { key, compiled, diagnostics };
  return lastCompiled;
}

export function evaluateRegexMetadata({ config, inputPath }: RegexMetadataTask, shared: RegexMetadataWorkerData): RegexMetadataPreview {
  const { compiled, diagnostics } = compileRules(config, shared);
  const result: RegexMetadataPreview = {
    inputPath: inputPath ?? '',
    matched: false,
    ruleIndex: null,
    groups: {},
    metadata: {},
    diagnostics: [...diagnostics],
  };
  if (result.diagnostics.length || inputPath === undefined) return result;

  for (const [ruleIndex, regex] of compiled.entries()) {
    const match = regex.exec(inputPath);
    if (!match?.groups) continue;
    const groups = Object.fromEntries(Object.entries(match.groups).filter((entry): entry is [string, string] => entry[1] !== undefined));
    const metadata = normalizeGroups(groups, ruleIndex, result.diagnostics, shared);
    if (!Object.keys(metadata).length) continue;
    return { ...result, matched: true, ruleIndex, groups, metadata };
  }
  return result;
}

function normalizeGroups(
  groups: Record<string, string>,
  ruleIndex: number,
  diagnostics: RegexMetadataDiagnostic[],
  shared: RegexMetadataWorkerData,
): RegexEngineFields {
  const metadata: RegexEngineFields = {};
  for (const [group, field, limit] of [
    ['title', 'title', 1000],
    ['series', 'seriesName', 200],
  ] as const) {
    const value = groups[group]?.trim();
    if (!value) continue;
    if (value.length > limit) diagnostics.push({ code: 'invalid_value', ruleIndex, field: group });
    else metadata[field] = value;
  }
  const seriesIndex = readSeriesNumber(groups.seriesIndex, 'seriesIndex', ruleIndex, diagnostics, shared);
  if (seriesIndex) {
    metadata.seriesIndex = seriesIndex;
    const volumeIndex = readSeriesNumber(groups.volumeIndex, 'volumeIndex', ruleIndex, diagnostics, shared);
    // A number after a volume number with no marker of its own is that volume's issue ("v1 024").
    const unit = classifyMarker(groups.unit, shared) ?? (volumeIndex ? 'issue' : undefined);
    if (unit) metadata.seriesUnit = unit;
    if (volumeIndex && (unit === 'chapter' || unit === 'issue')) metadata.seriesVolumeIndex = volumeIndex;
  }
  const author = groups.author?.trim();
  const authors = author
    ? [author]
    : groups.authors
        ?.split(';')
        .map((value) => value.trim())
        .filter(Boolean);
  if (authors?.length) {
    if (authors.some((value) => value.length > 200)) diagnostics.push({ code: 'invalid_value', ruleIndex, field: 'authors' });
    else metadata.authors = [...new Set(authors)];
  }
  const year = groups.publishedYear?.trim();
  if (year) {
    const parsed = /^\d{4}$/.test(year) ? parsePublishedYear(year) : undefined;
    if (parsed === undefined) diagnostics.push({ code: 'invalid_value', ruleIndex, field: 'publishedYear' });
    else metadata.publishedYear = parsed;
  }
  const date = groups.publishedDate?.trim();
  if (date) {
    if (!isPublishedDateKey(date)) diagnostics.push({ code: 'invalid_value', ruleIndex, field: 'publishedDate' });
    else {
      metadata.publishedDate = date;
      metadata.publishedYear = Number(date.slice(0, 4));
    }
  }
  const issuePath = groups.issue?.trim();
  if (issuePath) metadata.issuePath = issuePath;
  return metadata;
}

function readSeriesNumber(
  raw: string | undefined,
  field: 'seriesIndex' | 'volumeIndex',
  ruleIndex: number,
  diagnostics: RegexMetadataDiagnostic[],
  shared: RegexMetadataWorkerData,
): string | undefined {
  const value = raw?.trim();
  if (!value) return undefined;
  // The column only accepts plain decimals; a decimal comma is the one spelling worth repairing.
  const candidate = value.replace(/^(\d+),(\d+)$/, '$1.$2');
  if (candidate.length <= shared.seriesIndexMaxLength && shared.seriesIndexPattern.test(candidate)) return candidate;
  diagnostics.push({ code: 'invalid_value', ruleIndex, field });
  return undefined;
}

// Mirrors seriesUnitMarkerKey: the worker cannot import values from @bookorbit/types.
function classifyMarker(marker: string | undefined, shared: RegexMetadataWorkerData): SeriesUnit | undefined {
  if (!marker) return undefined;
  return shared.seriesUnitMarkers.get(
    marker
      .trim()
      .toLowerCase()
      .replace(/[.\s_-]+$/u, ''),
  );
}
