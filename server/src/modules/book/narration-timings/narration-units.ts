import type { NarrationSpan } from '@bookorbit/types';

import type { TextRange } from '../../position-converter/position-converter.service';
import type { AlignmentChapter } from '../../read-aloud-alignment/alignment-timeline';
import type { ChapterPlace } from '../../read-aloud-alignment/read-aloud-alignment.service';

/** Where each aligned audio file starts on the book's clock, or null for one the book no longer plays. */
type AudioOffsets = readonly (number | null)[];

/** One timed sentence, or word, on the book's clock. `index` is its place in the chapter's own arrays. */
export type NarrationUnit = { index: number; startMs: number; endMs: number };

/** A chapter's units in the order they are heard, which can differ from the order of the text. */
export function unitsInTimeOrder(chapter: AlignmentChapter, offsets: AudioOffsets): NarrationUnit[] {
  const units: NarrationUnit[] = [];
  for (const [index, begin] of chapter.begins.entries()) {
    const offset = offsets[chapter.audio[index]!];
    if (offset == null) continue;
    units.push({ index, startMs: offset + begin, endMs: offset + begin + chapter.durations[index]! });
  }
  return units.sort((a, b) => a.startMs - b.startMs || a.index - b.index);
}

/** Which chapter is heard when. A chapter interrupted by another gets a span for each part. */
export function narrationSpans(chapters: readonly AlignmentChapter[], places: readonly ChapterPlace[], offsets: AudioOffsets): NarrationSpan[] {
  const units = chapters
    .flatMap((chapter, index) => {
      const place = places[index];
      if (!place || place.sectionIndex === null) return [];
      const { sectionIndex, sameText: hasText } = place;
      return unitsInTimeOrder(chapter, offsets).map(({ startMs, endMs }) => ({ sectionIndex, startMs, endMs, hasText }));
    })
    .sort((a, b) => a.startMs - b.startMs);

  const spans: NarrationSpan[] = [];
  for (const unit of units) {
    const current = spans.at(-1);
    if (current?.sectionIndex === unit.sectionIndex) current.endMs = Math.max(current.endMs, unit.endMs);
    else spans.push(unit);
  }
  return spans;
}

/** Where each unit is in the chapter's text. Timings saved without ends take the next start in the text for one. */
export function textRanges({ starts, ends }: AlignmentChapter): TextRange[] {
  if (ends) return starts.map((start, index) => ({ start, end: ends[index]! }));
  const inTextOrder = [...new Set(starts)].sort((a, b) => a - b);
  const next = new Map(inTextOrder.map((start, index) => [start, inTextOrder[index + 1] ?? Infinity]));
  return starts.map((start) => ({ start, end: next.get(start)! }));
}
