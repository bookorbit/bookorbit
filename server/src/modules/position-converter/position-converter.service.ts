import { setImmediate as nextTurn } from 'node:timers/promises';

import { Injectable } from '@nestjs/common';

import { chapterIndexFromSpineStep, compareCfi, findElementById, parseCfi } from './cfi.utils';
import { chapterTextHash, namesakeIndex } from './chapter-match';
import { EpubDomService } from './epub-dom.service';
import {
  CfiToXPointerResult,
  ChapterDocument,
  ConversionResult,
  CONVERTER_VERSION,
  cfiPointToCollapsedCp,
  cfiPointToXPointer,
  cfiRangeToXPointer,
  collapsedPointToCfi,
  collapsedPointToXPointer,
  collapsedRangeToCfi,
  xpointerPointToCollapsed,
  xpointerPointToCfi,
  xpointerRangeToCfi,
} from './position-converter.core';
import { parseXPointer } from './xpointer.utils';

/** How far back `textBefore` looks for chapters, so a book of very short files is not read whole. */
const TEXT_BEFORE_MAX_SPINE_ITEMS = 12;
/** How many ranges are placed before other requests get a turn: a chapter timed by the word holds thousands. */
const RANGES_PER_TURN = 500;

export interface XPointerToCfiParams {
  bookFileId: number;
  pos0: string;
  pos1: string | null;
  text: string | null;
}

export interface CfiToXPointerParams {
  bookFileId: number;
  cfi: string;
  text: string | null;
}

export interface XPointerToCfiOutcome extends Record<string, unknown> {
  status: 'exact' | 'repaired' | 'failed';
  cfi?: string;
  chapterIndex?: number;
  reason?: string;
}

export interface CfiToXPointerOutcome extends Record<string, unknown> {
  status: 'exact' | 'repaired' | 'failed';
  pos0?: string;
  pos1?: string;
  chapterIndex?: number;
  reason?: string;
}

export interface FragmentToPositionsOutcome extends Record<string, unknown> {
  status: 'exact' | 'repaired' | 'failed';
  cfi?: string;
  koreaderProgress?: string | null;
  chapterIndex?: number;
  reason?: string;
}

export interface NearestFragmentOutcome extends Record<string, unknown> {
  status: 'exact' | 'repaired' | 'failed';
  fragment?: string;
  chapterIndex?: number;
  reason?: string;
}

/** A chapter named so that any copy of the book can be asked for it: only one with the same text answers. */
export interface ChapterRef {
  href: string;
  chapterIndex: number;
  textHash: string;
}

/** A stretch of a chapter's text in code points, `end` excluded. */
export interface TextRange {
  start: number;
  end: number;
}

/** A place in a book's text, `cp` code points into the chapter. */
export interface TextPoint extends ChapterRef {
  cp: number;
}

@Injectable()
export class PositionConverterService {
  readonly version = CONVERTER_VERSION;

  constructor(private readonly epubDom: EpubDomService) {}

  async xpointerToCfi(params: XPointerToCfiParams): Promise<XPointerToCfiOutcome> {
    const parsed = parseXPointer(params.pos0);
    if (!parsed) return { status: 'failed', reason: 'unparsable_pos0' };
    const chapterIndex = parsed.docFragmentIndex - 1;
    if (chapterIndex < 0) return { status: 'failed', reason: 'invalid_fragment' };

    const doc = await this.epubDom.getChapter(params.bookFileId, chapterIndex);
    if (!doc) return { status: 'failed', reason: 'chapter_unavailable', chapterIndex };

    const result: ConversionResult = xpointerRangeToCfi(doc, chapterIndex, params.pos0, params.pos1, params.text);
    if (result.status === 'failed') return { status: 'failed', reason: result.reason, chapterIndex };
    return { status: result.status, cfi: result.pos0, chapterIndex };
  }

  /** Converts a single reading-position xpointer (point, not range) to a point CFI. */
  async xpointerPointToCfi(params: { bookFileId: number; pos: string }): Promise<XPointerToCfiOutcome> {
    const parsed = parseXPointer(params.pos);
    if (!parsed) return { status: 'failed', reason: 'unparsable_pos0' };
    const chapterIndex = parsed.docFragmentIndex - 1;
    if (chapterIndex < 0) return { status: 'failed', reason: 'invalid_fragment' };

    const doc = await this.epubDom.getChapter(params.bookFileId, chapterIndex);
    if (!doc) return { status: 'failed', reason: 'chapter_unavailable', chapterIndex };

    const cfi = xpointerPointToCfi(doc, chapterIndex, params.pos);
    if (!cfi) return { status: 'failed', reason: 'unresolvable_structure', chapterIndex };
    return { status: 'exact', cfi, chapterIndex };
  }

  /**
   * Converts a collapsed point CFI to a single xpointer. Dogears have no highlighted
   * text to repair against, so this is structural only: it resolves or it fails.
   */
  async cfiPointToXpointer(params: { bookFileId: number; cfi: string; sourceBookFileId?: number }): Promise<CfiToXPointerOutcome> {
    const parsed = parseCfi(params.cfi);
    if (!parsed) return { status: 'failed', reason: 'unparsable_cfi' };
    const chapterIndex = chapterIndexFromSpineStep(parsed.spineStep);
    if (chapterIndex == null) return { status: 'failed', reason: 'missing_spine_step' };

    if (params.sourceBookFileId != null && params.sourceBookFileId !== params.bookFileId) {
      const source = await this.epubDom.getChapter(params.sourceBookFileId, chapterIndex);
      const point = source ? cfiPointToCollapsedCp(source, params.cfi) : null;
      const target = source && point != null ? await this.findSameChapter(params.sourceBookFileId, chapterIndex, source, params.bookFileId) : null;
      if (!target || point == null) return { status: 'failed', reason: 'chapter_text_mismatch', chapterIndex };
      const pos = collapsedPointToXPointer(target.doc, target.chapterIndex, clampToChapter(target.doc, point));
      return pos
        ? { status: 'repaired', pos0: pos, chapterIndex: target.chapterIndex }
        : { status: 'failed', reason: 'unresolvable_structure', chapterIndex: target.chapterIndex };
    }

    const doc = await this.epubDom.getChapter(params.bookFileId, chapterIndex);
    if (!doc) return { status: 'failed', reason: 'chapter_unavailable', chapterIndex };

    const pos = cfiPointToXPointer(doc, chapterIndex, params.cfi);
    if (!pos) return { status: 'failed', reason: 'unresolvable_structure', chapterIndex };
    return { status: 'exact', pos0: pos, chapterIndex };
  }

  async cfiToXpointer(params: CfiToXPointerParams): Promise<CfiToXPointerOutcome> {
    const parsed = parseCfi(params.cfi);
    if (!parsed) return { status: 'failed', reason: 'unparsable_cfi' };
    const chapterIndex = chapterIndexFromSpineStep(parsed.spineStep);
    if (chapterIndex == null) return { status: 'failed', reason: 'missing_spine_step' };

    const doc = await this.epubDom.getChapter(params.bookFileId, chapterIndex);
    if (!doc) return { status: 'failed', reason: 'chapter_unavailable', chapterIndex };

    const result: CfiToXPointerResult = cfiRangeToXPointer(doc, chapterIndex, params.cfi, params.text);
    if (result.status === 'failed') return { status: 'failed', reason: result.reason, chapterIndex };
    return { status: result.status, pos0: result.pos0, pos1: result.pos1, chapterIndex };
  }

  /**
   * The text of the chapters the reader has read, in reading order, the last one cut at their page:
   * never a word past it. Spine items with less than `minChars` of text, such as a title page, are
   * passed over. Null when the position cannot be placed in the file.
   */
  async textBefore(params: {
    bookFileId: number;
    cfi: string | null;
    xpointer: string | null;
    chapters: number;
    minChars: number;
  }): Promise<Array<{ chapterIndex: number; href: string; text: string }> | null> {
    const position = await this.resolvePositionCp(params.bookFileId, params.cfi, params.xpointer);
    if (position.status === 'failed') return null;
    const hrefs = await this.epubDom.getSpineHrefs(params.bookFileId);
    if (!hrefs) return null;

    const read: Array<{ chapterIndex: number; href: string; text: string }> = [];
    const keep = (chapterIndex: number, text: string) => {
      const href = hrefs[chapterIndex];
      if (href !== undefined && text.length >= params.minChars) read.unshift({ chapterIndex, href, text });
    };
    keep(position.chapterIndex, [...position.doc.index.collapsed].slice(0, position.cp).join(''));
    const earliest = Math.max(0, position.chapterIndex - TEXT_BEFORE_MAX_SPINE_ITEMS);
    for (let index = position.chapterIndex - 1; index >= earliest && read.length < params.chapters; index -= 1) {
      const doc = await this.epubDom.getChapter(params.bookFileId, index);
      if (doc) keep(index, doc.index.collapsed);
    }
    return read;
  }

  /** Orders two CFIs by reading position: negative when `a` comes first, null when either cannot be read. */
  compareCfi(a: string, b: string): number | null {
    return compareCfi(a, b);
  }

  async fragmentToPositions(params: {
    bookFileId: number;
    chapterIndex: number;
    fragment: string;
    sourceBookFileId?: number;
  }): Promise<FragmentToPositionsOutcome> {
    const fragment = params.fragment.replace(/^#/, '').trim();
    if (!fragment) return { status: 'failed', reason: 'missing_fragment' };
    if (params.chapterIndex < 0) return { status: 'failed', reason: 'invalid_chapter_index' };

    let doc: ChapterDocument | null;
    let chapterIndex = params.chapterIndex;
    let cp: number | null;
    let status: 'exact' | 'repaired' = 'exact';
    if (params.sourceBookFileId != null && params.sourceBookFileId !== params.bookFileId) {
      const sourceDoc = await this.epubDom.getChapter(params.sourceBookFileId, params.chapterIndex);
      const sourceElement = sourceDoc ? findElementById(sourceDoc.root, fragment) : null;
      const sourceRun = sourceElement && sourceDoc ? sourceDoc.index.firstRunWithin(sourceElement) : null;
      if (!sourceDoc || !sourceRun || sourceRun.collapsedLength <= 0) {
        return { status: 'failed', reason: 'source_fragment_not_found', chapterIndex: params.chapterIndex };
      }
      const target = await this.findSameChapter(params.sourceBookFileId, params.chapterIndex, sourceDoc, params.bookFileId);
      if (!target) return { status: 'failed', reason: 'chapter_text_mismatch', chapterIndex: params.chapterIndex };
      ({ doc, chapterIndex } = target);
      cp = clampToChapter(doc, sourceRun.collapsedStart);
      status = 'repaired';
    } else {
      doc = await this.epubDom.getChapter(params.bookFileId, chapterIndex);
      if (!doc) return { status: 'failed', reason: 'chapter_unavailable', chapterIndex };
      const element = findElementById(doc.root, fragment);
      const run = element ? doc.index.firstRunWithin(element) : null;
      if (element && (!run || run.collapsedLength <= 0)) {
        return { status: 'failed', reason: 'fragment_has_no_text', chapterIndex: params.chapterIndex };
      }
      cp = run?.collapsedStart ?? null;
    }
    if (cp == null) return { status: 'failed', reason: 'fragment_not_found', chapterIndex };

    const cfi = collapsedPointToCfi(doc, chapterIndex, cp);
    if (!cfi) return { status: 'failed', reason: 'cfi_generation_failed', chapterIndex };

    return { status, cfi, koreaderProgress: collapsedPointToXPointer(doc, chapterIndex, cp), chapterIndex };
  }

  /** The place a CFI or xpointer names, in terms another copy of the book can be asked about. */
  async locateTextPoint(params: { bookFileId: number; cfi: string | null; xpointer: string | null }): Promise<TextPoint | null> {
    const [position, hrefs] = await Promise.all([
      this.resolvePositionCp(params.bookFileId, params.cfi, params.xpointer),
      this.epubDom.getSpineHrefs(params.bookFileId),
    ]);
    if (position.status === 'failed') return null;
    const href = hrefs?.[position.chapterIndex];
    if (href === undefined) return null;
    return { href, chapterIndex: position.chapterIndex, textHash: chapterTextHash(position.doc), cp: position.cp };
  }

  /** The positions readers store for a place in the text, or null when this file does not hold that chapter word for word. */
  async textPointToPositions(params: { bookFileId: number; point: TextPoint }): Promise<{ cfi: string; koreaderProgress: string | null } | null> {
    const chapter = await this.findChapter(params.bookFileId, params.point);
    if (!chapter) return null;
    const cp = clampToChapter(chapter.doc, params.point.cp);
    const cfi = collapsedPointToCfi(chapter.doc, chapter.chapterIndex, cp);
    return cfi ? { cfi, koreaderProgress: collapsedPointToXPointer(chapter.doc, chapter.chapterIndex, cp) } : null;
  }

  /**
   * Many stretches of one chapter as this file's own CFI ranges, in the order given. Null for a
   * stretch that holds no text, and for the whole when this file does not hold the chapter word for word.
   */
  async textRangesToCfis(params: { bookFileId: number; chapter: ChapterRef; ranges: readonly TextRange[] }): Promise<(string | null)[] | null> {
    const chapter = await this.findChapter(params.bookFileId, params.chapter);
    if (!chapter) return null;
    const cfis: (string | null)[] = [];
    for (const [index, { start, end }] of params.ranges.entries()) {
      if (index > 0 && index % RANGES_PER_TURN === 0) await nextTurn();
      cfis.push(end > start ? collapsedRangeToCfi(chapter.doc, chapter.chapterIndex, start, end) : null);
    }
    return cfis;
  }

  /** Where in this file's spine the chapter is, or null when the file does not hold it word for word. */
  async findChapterIndex(bookFileId: number, chapter: ChapterRef): Promise<number | null> {
    return (await this.findChapter(bookFileId, chapter))?.chapterIndex ?? null;
  }

  async getSpineHrefs(bookFileId: number): Promise<string[] | null> {
    return this.epubDom.getSpineHrefs(bookFileId);
  }

  /** Changes whenever the file on disk does, for anything remembered about its contents. */
  async getFileVersion(bookFileId: number): Promise<string | null> {
    return this.epubDom.getFileVersion(bookFileId);
  }

  async nearestFragmentForPosition(params: {
    bookFileId: number;
    cfi?: string | null;
    xpointer?: string | null;
    candidates: Array<{ chapterIndex: number; fragment: string }>;
    sourceBookFileId?: number;
  }): Promise<NearestFragmentOutcome> {
    const resolved = await this.resolvePositionCp(params.bookFileId, params.cfi ?? null, params.xpointer ?? null);
    if (resolved.status === 'failed') return resolved;

    let candidateDoc = resolved.doc;
    let candidateCp = resolved.cp;
    let chapterIndex = resolved.chapterIndex;
    let status: 'exact' | 'repaired' = 'exact';
    if (params.sourceBookFileId != null && params.sourceBookFileId !== params.bookFileId) {
      const source = await this.findSameChapter(params.bookFileId, resolved.chapterIndex, resolved.doc, params.sourceBookFileId);
      // The candidates are the source file's, so a chapter it words differently is still placed in its order.
      chapterIndex = source?.chapterIndex ?? (await this.namesake(params.bookFileId, chapterIndex, params.sourceBookFileId)) ?? chapterIndex;
      if (source) {
        candidateDoc = source.doc;
        candidateCp = clampToChapter(source.doc, resolved.cp);
        status = 'repaired';
      } else if (params.candidates.some((candidate) => candidate.chapterIndex === chapterIndex)) {
        return { status: 'failed', reason: 'chapter_text_mismatch', chapterIndex };
      }
    }
    const candidates = params.candidates.filter((candidate) => candidate.chapterIndex === chapterIndex);
    if (candidates.length === 0) return { status: 'failed', reason: 'no_candidate_fragments', chapterIndex };

    let bestBefore: { fragment: string; distance: number } | null = null;
    let bestAfter: { fragment: string; distance: number } | null = null;
    for (const candidate of candidates) {
      const element = findElementById(candidateDoc.root, candidate.fragment);
      if (!element) continue;
      const run = candidateDoc.index.firstRunWithin(element);
      if (!run || run.collapsedLength <= 0) continue;
      const distance = candidateCp - run.collapsedStart;
      if (distance >= 0) {
        if (!bestBefore || distance < bestBefore.distance) bestBefore = { fragment: candidate.fragment, distance };
      } else {
        const afterDistance = Math.abs(distance);
        if (!bestAfter || afterDistance < bestAfter.distance) bestAfter = { fragment: candidate.fragment, distance: afterDistance };
      }
    }

    const best = bestBefore ?? bestAfter;
    if (!best) return { status: 'failed', reason: 'candidate_fragment_not_found', chapterIndex };
    return { status, fragment: best.fragment, chapterIndex };
  }

  /** The chapter of another copy of the book that reads word for word the same as this one. */
  private async findSameChapter(
    fromFileId: number,
    chapterIndex: number,
    doc: ChapterDocument,
    toFileId: number,
  ): Promise<{ doc: ChapterDocument; chapterIndex: number } | null> {
    const href = (await this.epubDom.getSpineHrefs(fromFileId))?.[chapterIndex];
    return this.findChapter(toFileId, { href: href ?? '', chapterIndex, textHash: chapterTextHash(doc) });
  }

  /** By name first: two chapters can share a text as short as a blank page, and an index can be off by an added one. */
  private async findChapter(bookFileId: number, chapter: ChapterRef): Promise<{ doc: ChapterDocument; chapterIndex: number } | null> {
    const hrefs = await this.epubDom.getSpineHrefs(bookFileId);
    const named = hrefs && chapter.href ? namesakeIndex(hrefs, chapter.href) : null;
    for (const chapterIndex of new Set([named ?? chapter.chapterIndex, chapter.chapterIndex])) {
      const doc = await this.epubDom.getChapter(bookFileId, chapterIndex);
      if (doc && chapterTextHash(doc) === chapter.textHash) return { doc, chapterIndex };
    }
    return null;
  }

  private async namesake(fromFileId: number, chapterIndex: number, toFileId: number): Promise<number | null> {
    const [from, to] = await Promise.all([this.epubDom.getSpineHrefs(fromFileId), this.epubDom.getSpineHrefs(toFileId)]);
    const href = from?.[chapterIndex];
    return href !== undefined && to ? namesakeIndex(to, href) : null;
  }

  private async resolvePositionCp(
    bookFileId: number,
    cfi: string | null,
    xpointer: string | null,
  ): Promise<
    { status: 'exact'; chapterIndex: number; cp: number; doc: ChapterDocument } | { status: 'failed'; reason: string; chapterIndex?: number }
  > {
    if (xpointer) {
      const parsed = parseXPointer(xpointer);
      if (!parsed) return { status: 'failed', reason: 'unparsable_xpointer' };
      const chapterIndex = parsed.docFragmentIndex - 1;
      if (chapterIndex < 0) return { status: 'failed', reason: 'invalid_fragment' };
      const doc = await this.epubDom.getChapter(bookFileId, chapterIndex);
      if (!doc) return { status: 'failed', reason: 'chapter_unavailable', chapterIndex };
      const cp = xpointerPointToCollapsed(doc, xpointer);
      if (cp == null) return { status: 'failed', reason: 'unresolvable_structure', chapterIndex };
      return { status: 'exact', chapterIndex, cp, doc };
    }

    if (cfi) {
      const parsed = parseCfi(cfi);
      if (!parsed) return { status: 'failed', reason: 'unparsable_cfi' };
      const chapterIndex = chapterIndexFromSpineStep(parsed.spineStep);
      if (chapterIndex == null) return { status: 'failed', reason: 'missing_spine_step' };
      const doc = await this.epubDom.getChapter(bookFileId, chapterIndex);
      if (!doc) return { status: 'failed', reason: 'chapter_unavailable', chapterIndex };
      const cp = cfiPointToCollapsedCp(doc, cfi);
      if (cp == null) return { status: 'failed', reason: 'unresolvable_structure', chapterIndex };
      return { status: 'exact', chapterIndex, cp, doc };
    }

    return { status: 'failed', reason: 'missing_position' };
  }
}

function clampToChapter(doc: ChapterDocument, cp: number): number {
  return Math.max(0, Math.min(cp, doc.index.collapsedCpLength));
}
