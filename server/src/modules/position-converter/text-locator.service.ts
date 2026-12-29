import { Injectable, Logger } from '@nestjs/common';

import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { EpubDomService } from './epub-dom.service';
import { chapterIndexFromSpineStep, parseCfi } from './cfi.utils';
import { cfiRangeToCollapsed, collapsedRangeToCfi } from './position-converter.core';
import { buildQuoteSearchText, findQuote, type QuoteMatch, quoteKey, sourceLengthOfLetters } from './quote-locator.core';
import {
  buildLocateIndex,
  findDensestMatch,
  LOCATE_MIN_QUERY_WORDS,
  LocateBookIndex,
  type LocatedRange,
  prepareRecognisedText,
  resolveLocatedRange,
  tokenizeWords,
} from './text-locator.core';

const EVENT = 'text_locator.index';
const INDEX_CACHE_MAX = 4;
/** Several long novels' worth. An omnibus beyond it is searched up to this point only. */
const MAX_INDEXED_WORDS = 3_000_000;
const MAX_READ_CHARS = 30_000_000;
const EXCERPT_MAX_LENGTH = 160;
const OPENING_PUNCTUATION = /^["'“‘«([]$/u;
const CLOSING_PUNCTUATION = /^[.,;:!?"'”’»)\]]$/u;

export type TextLocateOutcome =
  { status: 'matched'; chapterIndex: number; cfi: string; confidence: number; excerpt: string } | { status: 'no_match' } | { status: 'unavailable' };

/** Searching is synchronous, so a long list gives other requests a turn this often. */
const QUOTES_PER_TURN = 20;

export interface SavedQuote {
  text: string;
  /** Where the quote was, if its source recorded that. Used only when the same words are there. */
  cfi?: string | null;
}

export interface QuotePlace {
  cfi: string;
  chapterIndex: number;
  /** `exact`: the same words, in the one place they occur. `repaired`: the likeliest place. */
  status: 'exact' | 'repaired';
}

@Injectable()
export class TextLocatorService {
  private readonly logger = new Logger(TextLocatorService.name);
  private readonly indexes = new Map<number, { version: string; index: LocateBookIndex }>();
  private readonly building = new Map<string, Promise<LocateBookIndex | null>>();

  constructor(private readonly epubDom: EpubDomService) {}

  /** Finds where recognised page text appears in an EPUB or KEPUB file. */
  async locate(bookFileId: number, text: string): Promise<TextLocateOutcome> {
    const query = tokenizeWords(prepareRecognisedText(text)).words;
    if (query.length < LOCATE_MIN_QUERY_WORDS) return { status: 'no_match' };

    const index = await this.indexFor(bookFileId);
    if (!index) return { status: 'unavailable' };

    const candidate = findDensestMatch(index.words, query);
    if (!candidate) return { status: 'no_match' };
    const range = resolveLocatedRange(index, candidate);
    if (!range) return { status: 'no_match' };

    const doc = await this.epubDom.getChapter(bookFileId, range.chapterIndex);
    if (!doc) return { status: 'unavailable' };
    // The index and this document come from the same parse; a shorter document means the file changed.
    if (range.endCp > doc.index.collapsedCpLength) return { status: 'no_match' };

    // Words carry no punctuation, so a match starting at "Tickets" would leave out the quotation
    // mark that opens the sentence. Take in what directly touches either end.
    let startCp = range.startCp;
    let endCp = range.endCp;
    while (startCp > 0 && OPENING_PUNCTUATION.test(doc.index.extractCollapsed(startCp - 1, startCp))) startCp -= 1;
    while (endCp < doc.index.collapsedCpLength && CLOSING_PUNCTUATION.test(doc.index.extractCollapsed(endCp, endCp + 1))) endCp += 1;

    const cfi = collapsedRangeToCfi(doc, range.chapterIndex, startCp, endCp);
    if (!cfi) return { status: 'no_match' };

    return {
      status: 'matched',
      chapterIndex: range.chapterIndex,
      cfi,
      confidence: Math.round(candidate.share * 100) / 100,
      excerpt: excerptOf(doc.index.extractCollapsed(startCp, endCp)),
    };
  }

  /**
   * Finds each saved quote in an EPUB or KEPUB file. A null place means the quote is not in the text,
   * or is a short phrase that occurs more than once. Null for the whole list when the file has no
   * text to search.
   */
  async placeQuotes(bookFileId: number, quotes: readonly SavedQuote[]): Promise<(QuotePlace | null)[] | null> {
    const index = await this.indexFor(bookFileId);
    if (!index) return null;
    const search = buildQuoteSearchText(index.words);
    const places: (QuotePlace | null)[] = Array.from({ length: quotes.length }, () => null);
    const found: { at: number; match: QuoteMatch; range: LocatedRange }[] = [];

    for (const [at, quote] of quotes.entries()) {
      if (at > 0 && at % QUOTES_PER_TURN === 0) await new Promise((resolve) => setImmediate(resolve));
      const words = tokenizeWords(quote.text).words;
      if (words.length === 0) continue;
      places[at] = quote.cfi ? await this.verifiedPlace(bookFileId, quote.cfi, quote.text) : null;
      if (places[at]) continue;
      const match = findQuote(index, search, words);
      const range = match && resolveLocatedRange(index, match);
      if (match && range) found.push({ at, match, range });
    }

    // Only a few parsed chapters stay in memory, so each one is opened once for all its quotes.
    found.sort((a, b) => a.range.chapterIndex - b.range.chapterIndex);
    for (const { at, match, range } of found) {
      places[at] = await this.placeOf(bookFileId, index, match, range, quotes[at].text);
    }
    return places;
  }

  private async verifiedPlace(bookFileId: number, cfi: string, text: string): Promise<QuotePlace | null> {
    const chapterIndex = chapterIndexFromSpineStep(parseCfi(cfi)?.spineStep ?? null);
    if (chapterIndex === null) return null;
    const doc = await this.epubDom.getChapter(bookFileId, chapterIndex);
    const range = doc && cfiRangeToCollapsed(doc, cfi);
    if (!range || quoteKey(doc.index.extractCollapsed(range.startCp, range.endCp)) !== quoteKey(text)) return null;
    return { cfi, chapterIndex, status: 'exact' };
  }

  private async placeOf(
    bookFileId: number,
    index: LocateBookIndex,
    match: QuoteMatch,
    range: LocatedRange,
    text: string,
  ): Promise<QuotePlace | null> {
    const { chapterIndex } = range;
    const doc = await this.epubDom.getChapter(bookFileId, chapterIndex);
    if (!doc || range.endCp > doc.index.collapsedCpLength) return null;
    const length = doc.index.collapsedCpLength;
    const char = (cp: number) => doc.index.extractCollapsed(cp, cp + 1);
    const word = (at: number) => doc.index.extractCollapsed(index.starts[at], index.ends[at]);

    let { startCp, endCp } = range;
    if (match.skipStart > 0) startCp += sourceLengthOfLetters(word(match.firstWord), match.skipStart);
    if (match.takeEnd !== null) endCp = index.starts[match.lastWord] + sourceLengthOfLetters(word(match.lastWord), match.takeEnd);
    // Words carry no punctuation, so take in what the quote itself starts and ends with.
    const trimmed = text.trim();
    if (OPENING_PUNCTUATION.test([...trimmed][0] ?? '')) while (startCp > 0 && OPENING_PUNCTUATION.test(char(startCp - 1))) startCp -= 1;
    if (CLOSING_PUNCTUATION.test([...trimmed].at(-1) ?? '')) while (endCp < length && CLOSING_PUNCTUATION.test(char(endCp))) endCp += 1;

    const cfi = collapsedRangeToCfi(doc, chapterIndex, startCp, endCp);
    return cfi ? { cfi, chapterIndex, status: match.status } : null;
  }

  private async indexFor(bookFileId: number): Promise<LocateBookIndex | null> {
    const version = await this.epubDom.getFileVersion(bookFileId);
    if (!version) return null;

    const cached = this.indexes.get(bookFileId);
    if (cached?.version === version) {
      this.indexes.delete(bookFileId);
      this.indexes.set(bookFileId, cached);
      return cached.index;
    }

    const key = `${bookFileId}:${version}`;
    let build = this.building.get(key);
    if (!build) {
      build = this.build(bookFileId).finally(() => this.building.delete(key));
      this.building.set(key, build);
    }
    return build;
  }

  private async build(bookFileId: number): Promise<LocateBookIndex | null> {
    const startedAt = Date.now();
    this.logger.debug(`[${EVENT}] [start] bookFileId=${bookFileId} - building page text index`);
    try {
      const texts = await this.epubDom.readChapterTexts(bookFileId, MAX_READ_CHARS);
      if (!texts) {
        this.logger.debug(
          `[${EVENT}] [end] bookFileId=${bookFileId} durationMs=${Date.now() - startedAt} outcome=unavailable - page text index skipped`,
        );
        return null;
      }

      const index = buildLocateIndex(texts.chapters, MAX_INDEXED_WORDS);
      this.indexes.delete(bookFileId);
      this.indexes.set(bookFileId, { version: texts.version, index });
      while (this.indexes.size > INDEX_CACHE_MAX) {
        const oldest = this.indexes.keys().next().value as number;
        this.indexes.delete(oldest);
      }

      this.logger.debug(
        `[${EVENT}] [end] bookFileId=${bookFileId} durationMs=${Date.now() - startedAt} chapters=${index.chapters.length} words=${index.words.length} truncated=${index.truncated} - page text index built`,
      );
      return index;
    } catch (error) {
      const errorClass = error instanceof Error ? error.constructor.name : 'UnknownError';
      this.logger.warn(
        `[${EVENT}] [fail] bookFileId=${bookFileId} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${sanitizeLogValue(
          error instanceof Error ? error.message : 'unknown error',
        )}" - page text index failed`,
      );
      return null;
    }
  }
}

function excerptOf(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= EXCERPT_MAX_LENGTH) return clean;
  const cut = clean.slice(0, EXCERPT_MAX_LENGTH);
  const lastSpace = cut.lastIndexOf(' ');
  return (lastSpace > EXCERPT_MAX_LENGTH / 2 ? cut.slice(0, lastSpace) : cut).trimEnd();
}
