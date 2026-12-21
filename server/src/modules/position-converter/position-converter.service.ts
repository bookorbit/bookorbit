import { Injectable } from '@nestjs/common';

import { chapterIndexFromSpineStep, compareCfi, findElementById, parseCfi } from './cfi.utils';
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
  xpointerPointToCollapsed,
  xpointerPointToCfi,
  xpointerRangeToCfi,
} from './position-converter.core';
import { parseXPointer } from './xpointer.utils';

/** How far back `textBefore` looks for chapters, so a book of very short files is not read whole. */
const TEXT_BEFORE_MAX_SPINE_ITEMS = 12;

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

    const doc = await this.epubDom.getChapter(params.bookFileId, chapterIndex);
    if (!doc) return { status: 'failed', reason: 'chapter_unavailable', chapterIndex };

    if (params.sourceBookFileId != null && params.sourceBookFileId !== params.bookFileId) {
      const source = await this.epubDom.getChapter(params.sourceBookFileId, chapterIndex);
      const point = source ? cfiPointToCollapsedCp(source, params.cfi) : null;
      const mapped = source && point != null ? this.mapEquivalentChapterPoint(source, doc, point) : null;
      if (mapped == null) return { status: 'failed', reason: 'chapter_text_mismatch', chapterIndex };
      const pos = collapsedPointToXPointer(doc, chapterIndex, mapped);
      return pos ? { status: 'repaired', pos0: pos, chapterIndex } : { status: 'failed', reason: 'unresolvable_structure', chapterIndex };
    }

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

    const doc = await this.epubDom.getChapter(params.bookFileId, params.chapterIndex);
    if (!doc) return { status: 'failed', reason: 'chapter_unavailable', chapterIndex: params.chapterIndex };

    let cp: number | null;
    let status: 'exact' | 'repaired' = 'exact';
    if (params.sourceBookFileId != null && params.sourceBookFileId !== params.bookFileId) {
      const sourceDoc = await this.epubDom.getChapter(params.sourceBookFileId, params.chapterIndex);
      const sourceElement = sourceDoc ? findElementById(sourceDoc.root, fragment) : null;
      const sourceRun = sourceElement && sourceDoc ? sourceDoc.index.firstRunWithin(sourceElement) : null;
      if (!sourceDoc || !sourceRun || sourceRun.collapsedLength <= 0) {
        return { status: 'failed', reason: 'source_fragment_not_found', chapterIndex: params.chapterIndex };
      }
      cp = this.mapEquivalentChapterPoint(sourceDoc, doc, sourceRun.collapsedStart);
      if (cp == null) return { status: 'failed', reason: 'chapter_text_mismatch', chapterIndex: params.chapterIndex };
      status = 'repaired';
    } else {
      const element = findElementById(doc.root, fragment);
      const run = element ? doc.index.firstRunWithin(element) : null;
      if (element && (!run || run.collapsedLength <= 0)) {
        return { status: 'failed', reason: 'fragment_has_no_text', chapterIndex: params.chapterIndex };
      }
      cp = run?.collapsedStart ?? null;
    }
    if (cp == null) return { status: 'failed', reason: 'fragment_not_found', chapterIndex: params.chapterIndex };

    const cfi = collapsedPointToCfi(doc, params.chapterIndex, cp);
    if (!cfi) return { status: 'failed', reason: 'cfi_generation_failed', chapterIndex: params.chapterIndex };

    return {
      status,
      cfi,
      koreaderProgress: collapsedPointToXPointer(doc, params.chapterIndex, cp),
      chapterIndex: params.chapterIndex,
    };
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

    const candidates = params.candidates.filter((candidate) => candidate.chapterIndex === resolved.chapterIndex);
    if (candidates.length === 0) return { status: 'failed', reason: 'no_candidate_fragments', chapterIndex: resolved.chapterIndex };

    let candidateDoc = resolved.doc;
    let candidateCp = resolved.cp;
    let status: 'exact' | 'repaired' = 'exact';
    if (params.sourceBookFileId != null && params.sourceBookFileId !== params.bookFileId) {
      const sourceDoc = await this.epubDom.getChapter(params.sourceBookFileId, resolved.chapterIndex);
      if (!sourceDoc) return { status: 'failed', reason: 'source_chapter_unavailable', chapterIndex: resolved.chapterIndex };
      const mappedCp = this.mapEquivalentChapterPoint(resolved.doc, sourceDoc, resolved.cp);
      if (mappedCp == null) return { status: 'failed', reason: 'chapter_text_mismatch', chapterIndex: resolved.chapterIndex };
      candidateDoc = sourceDoc;
      candidateCp = mappedCp;
      status = 'repaired';
    }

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
    if (!best) return { status: 'failed', reason: 'candidate_fragment_not_found', chapterIndex: resolved.chapterIndex };
    return { status, fragment: best.fragment, chapterIndex: resolved.chapterIndex };
  }

  private mapEquivalentChapterPoint(source: ChapterDocument, target: ChapterDocument, sourceCp: number): number | null {
    if (source.index.collapsed !== target.index.collapsed) return null;
    return Math.max(0, Math.min(sourceCp, target.index.collapsedCpLength));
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
