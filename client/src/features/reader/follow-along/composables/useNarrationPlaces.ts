import { lastUnitIndexAt, neighbouringSentenceMs, sentenceStartMs, spanIndexAt, unitIndexAt } from '../lib/spoken-units'
import { firstUnitOnPage, unitAtSelection, type WrittenUnits } from '../lib/unit-at-range'
import type { Passage, useFollowPage } from './useFollowPage'
import type { NarratedChapter, useNarrationTimings } from './useNarrationTimings'

/** Translates between the audiobook's clock and the EPUB's text, both ways, in milliseconds. */
export function useNarrationPlaces(timings: ReturnType<typeof useNarrationTimings>, page: ReturnType<typeof useFollowPage>) {
  function writtenUnits(chapter: NarratedChapter, order = chapter.written): WrittenUnits {
    return { order, rangeOf: (unit) => page.rangeOf({ sectionIndex: chapter.sectionIndex, cfi: chapter.cfis[unit]! }) }
  }

  function spanAt(ms: number) {
    return timings.spans.value[spanIndexAt(timings.spans.value, ms)] ?? null
  }

  function passage(ms: number, unitAt: typeof unitIndexAt): Passage | null {
    const span = spanAt(ms)
    if (!span?.hasText) return null
    const chapter = timings.chapters.value.get(span.sectionIndex)
    if (!chapter) {
      void timings.loadChapter(span.sectionIndex)
      return null
    }
    const unit = unitAt(chapter, ms)
    return unit === null ? null : { sectionIndex: span.sectionIndex, cfi: chapter.cfis[unit]! }
  }

  /** What is spoken at `ms`. A chapter not fetched yet is asked for, and reads as nothing until it arrives. */
  const passageAt = (ms: number) => passage(ms, unitIndexAt)
  /** What was last spoken by `ms`, however long ago: a book is often stopped in the silence after a scene. */
  const lastPassageAt = (ms: number) => passage(ms, lastUnitIndexAt)

  /** Fetches the chapter spoken at `ms`, and gets the one after it ready. */
  async function prepare(ms: number) {
    const index = spanIndexAt(timings.spans.value, ms)
    const [span, following] = [timings.spans.value[index], timings.spans.value[index + 1]]
    if (following?.hasText) void timings.loadChapter(following.sectionIndex)
    if (span?.hasText) await timings.loadChapter(span.sectionIndex)
  }

  function nextNarratedMs(sectionIndex: number): number | null {
    const later = timings.spans.value.filter((span) => span.sectionIndex > sectionIndex)
    return later.length > 0 ? later.reduce((a, b) => (b.sectionIndex < a.sectionIndex ? b : a)).startMs : null
  }

  function firstSentenceOnPage(chapter: NarratedChapter, visible: Range): number | null {
    if (chapter.sentences) {
      const openers = new Set(chapter.sentences)
      const order = chapter.written.filter((unit) => openers.has(unit))
      const opener = firstUnitOnPage(writtenUnits(chapter, order), visible)
      if (opener !== null) return opener
    }
    return firstUnitOnPage(writtenUnits(chapter), visible) ?? unitAtSelection(writtenUnits(chapter), visible)
  }

  async function sentenceMs(sectionIndex: number, find: (chapter: NarratedChapter) => number | null): Promise<number | null> {
    if (timings.spans.value.some((span) => span.hasText && span.sectionIndex === sectionIndex)) {
      const chapter = await timings.loadChapter(sectionIndex)
      if (!chapter) return null
      const unit = find(chapter)
      if (unit !== null) return sentenceStartMs(chapter, unit)
    }
    return nextNarratedMs(sectionIndex)
  }

  /**
   * When the first sentence on the page is spoken, or the next one anybody reads; null after the last, and while the
   * times of a chapter somebody does read cannot be had.
   */
  function msAtPage(sectionIndex: number): Promise<number | null> {
    return sentenceMs(sectionIndex, (chapter) =>
      page.visible.value ? firstSentenceOnPage(chapter, page.visible.value) : (chapter.written[0] ?? null),
    )
  }

  /** When the sentence a selection begins in is spoken. */
  function msAtSelection(sectionIndex: number, selection: Range): Promise<number | null> {
    return sentenceMs(sectionIndex, (chapter) => unitAtSelection(writtenUnits(chapter), selection))
  }

  /** When the sentence before or after the one spoken at `ms` begins, over chapter borders too; null when there is none, or its chapter cannot be had. */
  async function neighbourMs(ms: number, direction: -1 | 1): Promise<number | null> {
    const spans = timings.spans.value
    const index = spanIndexAt(spans, ms)
    const span = spans[index]
    if (span?.hasText) {
      const chapter = await timings.loadChapter(span.sectionIndex)
      if (!chapter) return null
      const target = neighbouringSentenceMs(chapter, ms, direction)
      if (target !== null && target >= span.startMs && target < span.endMs) return target
    }

    const neighbour = spans[index + direction]
    if (!neighbour) return null
    if (direction === 1 || !neighbour.hasText) return neighbour.startMs
    const before = await timings.loadChapter(neighbour.sectionIndex)
    if (!before) return null
    const last = lastUnitIndexAt(before, neighbour.endMs - 1)
    return last === null ? neighbour.startMs : sentenceStartMs(before, last)
  }

  return { spanAt, passageAt, lastPassageAt, prepare, msAtPage, msAtSelection, neighbourMs }
}
