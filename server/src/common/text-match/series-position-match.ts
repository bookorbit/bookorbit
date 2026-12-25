import { foldTextForComparison, normalizeTitleText } from './title-match';

const YEAR = /^(?:19|20)\d{2}$/;
const SERIES_POSITION_MARKERS = new Set(['book', 'bk', 'vol', 'volume', 'part']);
const POSITION = /^(\d+(?:[.,]\d+)?)(?![\p{L}\p{M}\p{N}])/u;
// A trailing ISBN, with or without hyphens, must not turn a single volume into a pack.
const RANGE_END = /^\s*[-\u2013]\s*(\d{1,4}(?:[.,]\d+)?)(?![\p{L}\p{M}\p{N}]|\s*-\s*\d)/u;
const EXPLICIT_MARKER = /(?:^|[^\p{L}\p{M}\p{N}])(?:book|bk|vol(?:ume)?|part)\.?\s*(?:#\s*)?(?=\d)/gu;
const HASH_MARKER = /(?:^|[^\p{L}\p{M}\p{N}])#\s*(?=\d)/gu;
const V_MARKER = /[^\p{L}\p{M}\p{N}]v\.?(?=\d)/gu;
const TRAILING_TAGS = /^(?:\s*(?:\([^()]*\)|\[[^\]]*\]))*\s*$/u;

export interface SeriesPositionRange {
  from: number;
  to: number;
}

export function parseSeriesPosition(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = typeof value === 'number' ? value : Number(value.replace(',', '.'));
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

export function sameSeriesName(left: string | null | undefined, right: string | null | undefined): boolean {
  if (!left?.trim() || !right?.trim()) return false;
  return normalizeTitleText(left) === normalizeTitleText(right);
}

export function inferSeriesPositionFromTitle(title: string, seriesName: string | null | undefined): SeriesPositionRange | null {
  const folded = foldTextForComparison(title);
  const series = seriesName && normalizeTitleText(seriesName);
  let seriesEnd = 0;
  if (series) {
    // Keep offsets in the folded title. Normalising punctuation to spaces loses both ranges and decimals.
    const words = [...folded.matchAll(/[\p{L}\p{M}\p{N}]+/gu)];
    const tokens = series.split(' ');
    for (let start = 0; start <= words.length - tokens.length; start++) {
      if (!tokens.every((token, offset) => words[start + offset][0] === token)) continue;
      let next = start + tokens.length;
      const last = words[next - 1];
      seriesEnd = last.index + last[0].length;
      if (SERIES_POSITION_MARKERS.has(words[next]?.[0] ?? '')) next++;
      if (!words[next]) continue;
      const tail = folded.slice(words[next].index);
      const position = readPosition(tail.replace(/^v\.?(?=\d)/u, ''));
      if (position) return position;
    }
  }

  for (const marker of [EXPLICIT_MARKER, HASH_MARKER]) {
    for (const match of folded.matchAll(marker)) {
      const position = readPosition(folded.slice(match.index + match[0].length));
      if (position) return position;
    }
  }

  // Away from the series name, a version like "Mission v2 Impossible" is not a volume.
  if (series) {
    for (const match of folded.matchAll(V_MARKER)) {
      if (match.index < seriesEnd) continue;
      const position = readPosition(folded.slice(match.index + match[0].length), true);
      if (position) return position;
    }
  }

  return null;
}

function readPosition(tail: string, terminal = false): SeriesPositionRange | null {
  const first = POSITION.exec(tail);
  if (!first) return null;
  const from = parseInferredPosition(first[1]);
  if (from === null) return null;

  const last = RANGE_END.exec(tail.slice(first[0].length));
  if (terminal && !TRAILING_TAGS.test(tail.slice(first[0].length + (last?.[0].length ?? 0)))) return null;
  const to = last && parseInferredPosition(last[1]);
  return { from, to: to !== null && to >= from ? to : from };
}

function parseInferredPosition(value: string): number | null {
  // Scene names use dots as separators: "04.2023" is volume four followed by its year.
  const [whole, fraction] = value.split(/[.,]/);
  if (YEAR.test(whole)) return null;
  return parseSeriesPosition(fraction && YEAR.test(fraction) ? whole : value);
}
