/**
 * When each stretch of an EPUB is spoken in the book's separate audiobook, so a reader can highlight
 * the text while the audiobook plays. Served by `GET /books/:id/narration-timings?fileId=`.
 */
export type NarrationTimings =
  /** Nothing was timed for this EPUB, or a file has changed since it was. */
  | { status: "none" | "outdated" }
  | {
      status: "ready";
      /** False when the reader turned progress sync off for this book, so listening does not move the EPUB's place. */
      syncsProgress: boolean;
      /** Which chapter is spoken when, in time order. A chapter can appear more than once. */
      spans: NarrationSpan[];
    };

/** Times are milliseconds on the book's clock, the one `AudiobookManifestChapter.startMs` counts in. */
export interface NarrationSpan {
  /** The chapter's place in the spine of the EPUB asked about. */
  sectionIndex: number;
  startMs: number;
  endMs: number;
  /** False when the chapter reads differently from what was timed, so nothing in it can be highlighted. */
  hasText: boolean;
}

/**
 * One chapter's sentences, or its words, in the order they are spoken. The arrays have the same
 * length, and are empty for a chapter nobody narrates.
 * Served by `GET /books/:id/narration-timings/:sectionIndex?fileId=`.
 */
export interface NarrationChapterTimings {
  sectionIndex: number;
  /** CFI ranges in the EPUB asked about. */
  cfis: string[];
  startsMs: number[];
  endsMs: number[];
  /** The index of the first word of each sentence. Missing when each entry is a whole sentence. */
  sentences?: number[];
}
