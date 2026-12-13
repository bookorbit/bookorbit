/**
 * Pure conversion core between KOReader XPointer ranges and EPUB CFI ranges over a
 * parsed chapter document. Structure resolves positions, but the stored highlight
 * text is the truth: every conversion is verified by extracting the resolved range
 * and comparing normalized text, with search-based re-anchoring as repair.
 */

import * as cheerio from 'cheerio';

import { ChapterTextIndex, normalizeForSearch, type RawPoint, TextRun } from './chapter-text-index';
import {
  CfiNode,
  ResolvedCfiPoint,
  cfiFromPoint,
  cfiFromRangePoints,
  isTextNode,
  joinCfiIndirection,
  parseCfi,
  resolveCfiParts,
  spineCfiForChapterIndex,
} from './cfi.utils';
import { decodeNamedEntities } from './xhtml-entities';
import { buildXPointer, buildXPointerPath, parseXPointer, resolveXPointerElement } from './xpointer.utils';

export const CONVERTER_VERSION = 3;

const ENGINE_TEXT_SPLIT_SIZE = 8192;

/** KOReader sidecar text is truncated at 10000 chars; treat near-limit text as a prefix. */
const TRUNCATED_TEXT_THRESHOLD = 9990;
const EXACT_HINT_TOLERANCE_CP = 2;

export interface ChapterDocument {
  root: CfiNode;
  index: ChapterTextIndex;
}

export interface ConversionSuccess {
  status: 'exact' | 'repaired';
  pos0: string;
  pos1: string | null;
}

export interface ConversionFailure {
  status: 'failed';
  reason: string;
}

export type ConversionResult = ConversionSuccess | ConversionFailure;

export function parseChapterDocument(xhtml: string, canonicalKepub = false): ChapterDocument {
  const $ = cheerio.load(decodeNamedEntities(xhtml), { xml: true });
  if (canonicalKepub) {
    // Match the iOS CFI projection, retaining text order and semantic markup.
    $('span.koboSpan, div#book-columns, div#book-inner').each((_index, wrapper) => {
      $(wrapper).replaceWith($(wrapper).contents());
    });
  }
  const root = $.root()[0] as unknown as CfiNode;
  if (xhtml.length < ENGINE_TEXT_SPLIT_SIZE) return { root, index: new ChapterTextIndex(root) };
  // CREngine splits source before entity decoding; decoded text lengths cannot determine its node indexes.
  const rawRoot = cheerio.load(xhtml, { xml: { decodeEntities: false } }).root()[0] as unknown as CfiNode;
  const boundaries = new Map<CfiNode, number[]>();
  const visit = (node: CfiNode, raw: CfiNode) => {
    if (isTextNode(node) && Array.from(raw.data ?? '').length >= ENGINE_TEXT_SPLIT_SIZE) {
      const chars = Array.from(raw.data ?? '');
      const offsets = [0];
      let consumed = 0;
      let decoded = '';
      while (consumed < chars.length) {
        let end = Math.min(consumed + ENGINE_TEXT_SPLIT_SIZE, chars.length);
        if (end - consumed === ENGINE_TEXT_SPLIT_SIZE) {
          for (let i = end - 1; i >= consumed; i -= 1) {
            if (chars[i] === ' ' || chars[i] === '\n' || chars[i] === '\r') {
              end = i + 1;
              break;
            }
          }
        }
        const chunk = chars.slice(consumed, end).join('');
        decoded += cheerio
          .load(`<p>${decodeNamedEntities(chunk)}</p>`, { xml: true })('p')
          .text();
        offsets.push(decoded.length);
        consumed = end;
      }
      boundaries.set(node, decoded === node.data ? offsets : []);
    }
    for (let i = 0; i < (node.children?.length ?? 0); i += 1) {
      const rawChild = raw.children?.[i];
      if (rawChild) visit(node.children![i], rawChild);
    }
  };
  visit(root, rawRoot);
  return { root, index: new ChapterTextIndex(root, boundaries) };
}

interface StructuralAnchor {
  cp: number;
  resolved: boolean;
  point?: RawPoint;
}

function xpointerAnchor(doc: ChapterDocument, pos: string, exclusiveEnd: boolean): StructuralAnchor | null {
  const parsed = parseXPointer(pos);
  if (!parsed) return null;
  const element = resolveXPointerElement(doc.root, parsed.steps);
  if (!element) return null;

  const directRuns = doc.index.runsOfParent(element);
  const directRun = parsed.textIndex != null ? directRuns[parsed.textIndex - 1] : undefined;
  const run = directRun ?? doc.index.firstRunWithin(element);
  if (!run) return null;

  if (parsed.offset == null) {
    return { cp: exclusiveEnd ? run.collapsedStart + run.collapsedLength : run.collapsedStart, resolved: false };
  }
  const point = doc.index.rawPointForEngineOffset(run, parsed.offset);
  return {
    cp: point ? (doc.index.collapsedFromNodePoint(point.node, point.offset) ?? run.collapsedStart) : run.collapsedStart,
    resolved: parsed.offset <= run.engineRawOffsets.length,
    point: directRun ? (point ?? undefined) : undefined,
  };
}

/**
 * Converts a KOReader xpointer range to a foliate range CFI.
 * The returned pos0 carries the full range CFI; pos1 is always null.
 */
export function xpointerRangeToCfi(
  doc: ChapterDocument,
  chapterIndex: number,
  pos0: string,
  pos1: string | null,
  text: string | null,
): ConversionResult {
  const p0 = parseXPointer(pos0);
  if (!p0) return { status: 'failed', reason: 'unparsable_pos0' };
  if (p0.docFragmentIndex !== chapterIndex + 1) return { status: 'failed', reason: 'fragment_mismatch' };
  const p1 = pos1 ? parseXPointer(pos1) : null;
  if (pos1 && !p1) return { status: 'failed', reason: 'unparsable_pos1' };
  if (p1 && p1.docFragmentIndex !== p0.docFragmentIndex) return { status: 'failed', reason: 'cross_fragment_range' };

  const anchor0 = xpointerAnchor(doc, pos0, false);
  const anchor1 = pos1 ? xpointerAnchor(doc, pos1, true) : null;

  let startCp: number | null;
  let endCp: number | null;
  let status: 'exact' | 'repaired';

  const normalizedText = text ? normalizeForSearch(text) : '';
  if (normalizedText) {
    const truncated = text!.length >= TRUNCATED_TEXT_THRESHOLD;
    if (anchor0?.point && anchor1?.point) {
      const rawWithRuby = doc.index.extractRawRangeWithRuby(anchor0.point, anchor1.point);
      const normalizedRaw = rawWithRuby == null ? '' : normalizeForSearch(rawWithRuby);
      if (normalizedRaw === normalizedText || (truncated && normalizedRaw.startsWith(normalizedText))) {
        const cfi = rawRangeToCfi(chapterIndex, anchor0.point, anchor1.point);
        if (cfi) return { status: 'exact', pos0: cfi, pos1: null };
      }
    }
    const match = doc.index.searchNormalized(normalizedText, anchor0?.cp ?? null);
    if (match) {
      startCp = match.startCp;
      endCp = truncated && anchor1 ? anchor1.cp : match.endCp;
      const startAgrees = anchor0 != null && anchor0.resolved && Math.abs(match.startCp - anchor0.cp) <= EXACT_HINT_TOLERANCE_CP;
      status = startAgrees && (!truncated || (anchor1?.resolved ?? false)) ? 'exact' : 'repaired';
    } else if (anchor0 && anchor1) {
      startCp = anchor0.cp;
      endCp = anchor1.cp;
      const extracted = doc.index.extractCollapsed(startCp, endCp);
      if (normalizeForSearch(extracted) !== normalizedText) return { status: 'failed', reason: 'text_mismatch' };
      status = 'exact';
    } else {
      return { status: 'failed', reason: 'text_not_found' };
    }
  } else {
    if (!anchor0 || !anchor1) return { status: 'failed', reason: 'unresolvable_structure' };
    startCp = anchor0.cp;
    endCp = anchor1.cp;
    status = anchor0.resolved && anchor1.resolved ? 'exact' : 'repaired';
  }

  if (startCp == null || endCp == null || endCp <= startCp) return { status: 'failed', reason: 'empty_range' };

  const cfi = collapsedRangeToCfi(doc, chapterIndex, startCp, endCp);
  if (!cfi) return { status: 'failed', reason: 'cfi_generation_failed' };
  return { status, pos0: cfi, pos1: null };
}

/** Builds a full range CFI (with spine indirection) from a collapsed cp range. */
export function collapsedRangeToCfi(doc: ChapterDocument, chapterIndex: number, startCp: number, endCp: number): string | null {
  const startPoint = doc.index.startPointFromCollapsed(startCp);
  const endPoint = doc.index.endPointFromCollapsed(endCp);
  return startPoint && endPoint ? rawRangeToCfi(chapterIndex, startPoint, endPoint) : null;
}

function rawRangeToCfi(chapterIndex: number, startPoint: RawPoint, endPoint: RawPoint): string | null {
  try {
    const localCfi = cfiFromRangePoints(startPoint, endPoint);
    return joinCfiIndirection(spineCfiForChapterIndex(chapterIndex), localCfi);
  } catch {
    return null;
  }
}

/** Builds a full point CFI (with spine indirection) from a collapsed cp index. */
export function collapsedPointToCfi(doc: ChapterDocument, chapterIndex: number, cp: number): string | null {
  const point = doc.index.startPointFromCollapsed(cp);
  if (!point) return null;
  try {
    return joinCfiIndirection(spineCfiForChapterIndex(chapterIndex), cfiFromPoint(point));
  } catch {
    return null;
  }
}

/** Builds a point xpointer from a collapsed cp index. */
export function collapsedPointToXPointer(doc: ChapterDocument, chapterIndex: number, cp: number): string | null {
  const run = doc.index.runAtCollapsed(cp, 'forward') ?? doc.index.runAtCollapsed(cp, 'backward');
  if (!run) return null;
  const point = doc.index.startPointFromCollapsed(cp);
  const engine = point ? doc.index.enginePointOfRawPoint(point.node, point.offset) : null;
  return engine ? buildXPointer(engine.run.parent, chapterIndex + 1, engine.run.runIndex, engine.run.runCount, engine.offset) : null;
}

export function cfiPointToXPointer(doc: ChapterDocument, chapterIndex: number, cfi: string): string | null {
  const parsed = parseCfi(cfi);
  const point = parsed ? resolveCfiParts(doc.root, parsed.start) : null;
  if (!point?.node) return null;
  if (!isTextNode(point.node)) return buildXPointerPath(point.node, chapterIndex + 1);
  const engine = doc.index.enginePointOfRawPoint(point.node, point.offset ?? 0);
  return engine ? buildXPointer(engine.run.parent, chapterIndex + 1, engine.run.runIndex, engine.run.runCount, engine.offset) : null;
}

export function xpointerPointToCfi(doc: ChapterDocument, chapterIndex: number, pos: string): string | null {
  const parsed = parseXPointer(pos);
  if (!parsed || parsed.docFragmentIndex !== chapterIndex + 1) return null;
  const element = resolveXPointerElement(doc.root, parsed.steps);
  if (!element) return null;
  if (!/\/text\(\)/.test(pos)) {
    if (parsed.offset != null && parsed.offset !== 0) return null;
    return joinCfiIndirection(spineCfiForChapterIndex(chapterIndex), cfiFromPoint({ node: element, offset: 0 }));
  }
  if (parsed.textIndex == null || parsed.offset == null) {
    const cp = xpointerPointToCollapsed(doc, pos);
    return cp == null ? null : collapsedPointToCfi(doc, chapterIndex, cp);
  }
  const run = doc.index.runsOfParent(element)[parsed.textIndex - 1];
  const point = run ? doc.index.rawPointForEngineOffset(run, parsed.offset) : null;
  return point ? joinCfiIndirection(spineCfiForChapterIndex(chapterIndex), cfiFromPoint(point)) : null;
}

/** Resolves a point xpointer to its collapsed cp index (null when structure is unresolvable). */
export function xpointerPointToCollapsed(doc: ChapterDocument, pos: string): number | null {
  return xpointerAnchor(doc, pos, false)?.cp ?? null;
}

function cfiPointToCollapsed(doc: ChapterDocument, point: ResolvedCfiPoint | null, exclusiveEnd: boolean): number | null {
  if (!point?.node) return null;
  if (isTextNode(point.node)) {
    return doc.index.collapsedFromNodePoint(point.node, point.offset ?? 0);
  }
  const run = doc.index.firstRunWithin(point.node);
  if (!run) return null;
  if (exclusiveEnd) {
    const last = lastRunWithin(doc, point.node) ?? run;
    return last.collapsedStart + last.collapsedLength;
  }
  return run.collapsedStart;
}

function lastRunWithin(doc: ChapterDocument, element: CfiNode): TextRun | null {
  if (isTextNode(element)) return doc.index.runOfTextNode(element);
  const children = element.children ?? [];
  for (let i = children.length - 1; i >= 0; i -= 1) {
    const found = lastRunWithin(doc, children[i]);
    if (found) return found;
  }
  return null;
}

export interface XPointerPair {
  status: 'exact' | 'repaired';
  pos0: string;
  pos1: string;
}

export type CfiToXPointerResult = XPointerPair | ConversionFailure;

export interface CollapsedRange {
  startCp: number;
  endCp: number;
}

/** Structurally resolves a range (or point) CFI to its collapsed cp range, without text repair. */
export function cfiRangeToCollapsed(doc: ChapterDocument, cfi: string): CollapsedRange | null {
  const parsed = parseCfi(cfi);
  if (!parsed) return null;
  const startResolved = resolveCfiParts(doc.root, parsed.start);
  const endResolved = resolveCfiParts(doc.root, parsed.end);
  const startCp = cfiPointToCollapsed(doc, startResolved, false);
  const endCp = cfiPointToCollapsed(doc, endResolved, true);
  if (startCp == null || endCp == null || endCp <= startCp) return null;
  return { startCp, endCp };
}

/** Structurally resolves a point CFI (or range start) to its collapsed cp index. */
export function cfiPointToCollapsedCp(doc: ChapterDocument, cfi: string): number | null {
  const parsed = parseCfi(cfi);
  if (!parsed) return null;
  const startResolved = resolveCfiParts(doc.root, parsed.start);
  return cfiPointToCollapsed(doc, startResolved, false);
}

/** Builds an xpointer pair from a collapsed cp range. */
export function collapsedRangeToXPointerPair(
  doc: ChapterDocument,
  chapterIndex: number,
  startCp: number,
  endCp: number,
): { pos0: string; pos1: string } | null {
  const startRun = doc.index.runAtCollapsed(startCp, 'forward');
  const endRun = doc.index.runAtCollapsed(endCp - 1, 'backward');
  if (!startRun || !endRun) return null;

  const start = doc.index.startPointFromCollapsed(startCp);
  const end = doc.index.endPointFromCollapsed(endCp);
  return start && end ? rawRangeToXPointerPair(doc, chapterIndex, start, end) : null;
}

function rawRangeToXPointerPair(doc: ChapterDocument, chapterIndex: number, start: RawPoint, end: RawPoint): { pos0: string; pos1: string } | null {
  const engineStart = doc.index.enginePointOfRawPoint(start.node, start.offset);
  const engineEnd = doc.index.enginePointOfRawPoint(end.node, end.offset);
  if (!engineStart || !engineEnd) return null;
  const docFragmentIndex = chapterIndex + 1;
  const pos0 = buildXPointer(engineStart.run.parent, docFragmentIndex, engineStart.run.runIndex, engineStart.run.runCount, engineStart.offset);
  const pos1 = buildXPointer(engineEnd.run.parent, docFragmentIndex, engineEnd.run.runIndex, engineEnd.run.runCount, engineEnd.offset);
  if (!pos0 || !pos1) return null;
  return { pos0, pos1 };
}

/** Converts a foliate range CFI (doc-local parts already split by caller) to xpointers. */
export function cfiRangeToXPointer(doc: ChapterDocument, chapterIndex: number, cfi: string, text: string | null): CfiToXPointerResult {
  const parsed = parseCfi(cfi);
  if (!parsed) return { status: 'failed', reason: 'unparsable_cfi' };

  const startResolved = resolveCfiParts(doc.root, parsed.start);
  const endResolved = resolveCfiParts(doc.root, parsed.end);
  let startCp = cfiPointToCollapsed(doc, startResolved, false);
  let endCp = cfiPointToCollapsed(doc, endResolved, true);
  const structuralOk = startCp != null && endCp != null && endCp > startCp;

  let status: 'exact' | 'repaired' = 'repaired';
  const normalizedText = text ? normalizeForSearch(text) : '';
  if (normalizedText) {
    const extracted = structuralOk ? doc.index.extractCollapsed(startCp!, endCp!) : '';
    if (structuralOk && normalizeForSearch(extracted) === normalizedText) {
      status = 'exact';
    } else {
      if (startResolved?.node && endResolved?.node) {
        const start = { node: startResolved.node, offset: startResolved.offset ?? 0 };
        const end = { node: endResolved.node, offset: endResolved.offset ?? 0 };
        const rawWithRuby = doc.index.extractRawRangeWithRuby(start, end);
        if (rawWithRuby != null && normalizeForSearch(rawWithRuby) === normalizedText) {
          const pair = rawRangeToXPointerPair(doc, chapterIndex, start, end);
          if (pair) return { status: 'exact', ...pair };
        }
      }
      const match = doc.index.searchNormalized(normalizedText, startCp);
      if (match) {
        startCp = match.startCp;
        endCp = match.endCp;
        status = 'repaired';
      } else if (!structuralOk) {
        return { status: 'failed', reason: 'text_not_found' };
      }
    }
  } else if (!structuralOk) {
    return { status: 'failed', reason: 'unresolvable_structure' };
  } else {
    status = 'exact';
  }

  if (startCp == null || endCp == null || endCp <= startCp) return { status: 'failed', reason: 'empty_range' };

  const pair = collapsedRangeToXPointerPair(doc, chapterIndex, startCp, endCp);
  if (!pair) return { status: 'failed', reason: 'xpointer_generation_failed' };

  return { status, pos0: pair.pos0, pos1: pair.pos1 };
}
