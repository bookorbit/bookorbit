import type { StoryGuideAnchor } from '@bookorbit/types';

import type { TextWorkerFile } from '../text/book-text-reader';
import type { BookText } from '../text/book-text.types';
import { STORY_TEXT_EXTRACTION_VERSION } from '../text/extraction-version';
import { storyLanguage } from '../text/story-language';
import { storySections, storyTextKey, type StorySection } from '../text/story-sections';
import { packLandmarks, packSpots, unpackLandmarks, unpackSpots } from './pack';
import type { GuideBody } from './guide-body';
import { fitPrint, foldBook, placeGuide, printOf, type PlacedGuide, type PrintSection, type StoryFit } from './story-print';

/** A source to match with the file, packed as it is stored. */
export interface PackedSource {
  letters: number;
  landmarks: Uint8Array;
  spots: Uint8Array;
}

/** What to do with a file once it is read; each is optional, and the facts always come back. */
export interface StoryPrintRequest {
  /** Make the file's print, with these anchors of its guide as the spots. */
  print?: { anchors: StoryGuideAnchor[] };
  /** Match and place these, in this order. */
  sources?: PackedSource[];
  /** Place this guide, whose places are numbers of the source's spots. */
  guide?: { source: PackedSource; body: GuideBody<number> };
}

export interface StoryPrintWorkerData extends TextWorkerFile {
  request: StoryPrintRequest;
}

/** A print as it is stored and exported. */
export interface PackedPrint extends PackedSource {
  sketch: number[];
  sections: PrintSection[];
}

export interface StoryPrintAnswer {
  textKey: string;
  language: string | null;
  words: number;
  sections: StorySection[];
  print: PackedPrint | null;
  fits: StoryFit[];
  guide: PlacedGuide | null;
}

export function answerStoryPrint(book: BookText, { request }: Pick<StoryPrintWorkerData, 'request'>): StoryPrintAnswer {
  const sections = storySections(book);
  const text = foldBook(book, sections);
  const bySection = new Map(book.sections.map((section) => [section.index, section.text]));
  let print: PackedPrint | null = null;
  if (request.print) {
    const made = printOf(text, sections, request.print.anchors);
    print = { ...made, landmarks: packLandmarks(made.landmarks), spots: packSpots(made.spots) };
  }
  return {
    textKey: storyTextKey(book, sections, STORY_TEXT_EXTRACTION_VERSION),
    language: storyLanguage(
      book.languages,
      sections.map((section) => bySection.get(section.s)?.slice(section.start, section.end) ?? ''),
    ),
    words: sections.reduce((total, section) => total + section.words, 0),
    sections,
    print,
    fits: (request.sources ?? []).map((source) => fitPrint(unpackSource(source), text)),
    guide: request.guide ? placeGuide(unpackSource(request.guide.source), request.guide.body, text) : null,
  };
}

function unpackSource({ letters, landmarks, spots }: PackedSource) {
  return { landmarks: unpackLandmarks(landmarks, letters), spots: unpackSpots(spots, letters) };
}
