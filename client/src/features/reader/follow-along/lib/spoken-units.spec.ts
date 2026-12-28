import type { NarrationChapterTimings, NarrationSpan } from '@bookorbit/types'
import { describe, expect, it } from 'vitest'
import { lastUnitIndexAt, neighbouringSentenceMs, sentenceStartMs, spanIndexAt, unitIndexAt } from './spoken-units'

const sentences: NarrationChapterTimings = {
  sectionIndex: 3,
  cfis: ['a', 'b', 'c'],
  startsMs: [10_000, 14_000, 30_000],
  endsMs: [13_800, 18_000, 33_000],
}
/** "One two. Three four five." */
const words: NarrationChapterTimings = {
  sectionIndex: 3,
  cfis: ['a', 'b', 'c', 'd', 'e'],
  startsMs: [1_000, 1_400, 3_000, 3_300, 3_600],
  endsMs: [1_300, 1_900, 3_250, 3_550, 4_000],
  sentences: [0, 2],
}
const spans: NarrationSpan[] = [
  { sectionIndex: 0, startMs: 0, endMs: 9_000, hasText: false },
  { sectionIndex: 3, startMs: 9_000, endMs: 40_000, hasText: true },
]

describe('what is spoken when', () => {
  it('finds the stretch the voice is in, and none before the first', () => {
    expect([0, 8_999, 9_000, 99_000].map((ms) => spanIndexAt(spans, ms))).toEqual([0, 0, 1, 1])
    expect(spanIndexAt([], 5)).toBe(-1)
    expect(spanIndexAt([spans[1]!], 5)).toBe(-1)
  })

  it('keeps a sentence through a short breath and drops it in a long silence', () => {
    expect([9_999, 10_000, 13_900, 14_000, 19_400, 19_600, 30_000].map((ms) => unitIndexAt(sentences, ms))).toEqual([null, 0, 0, 1, 1, null, 2])
  })

  it('still knows the last words after a long silence', () => {
    expect([9_999, 25_000, 90_000].map((ms) => lastUnitIndexAt(sentences, ms))).toEqual([null, 1, 2])
  })
})

describe('whole sentences', () => {
  it('begins a word with its sentence', () => {
    expect([0, 1, 2, 4].map((word) => sentenceStartMs(words, word))).toEqual([1_000, 1_000, 3_000, 3_000])
    expect(sentenceStartMs(sentences, 1)).toBe(14_000)
  })

  it('goes on to the next sentence, not the next word', () => {
    expect(neighbouringSentenceMs(words, 1_100, 1)).toBe(3_000)
    expect(neighbouringSentenceMs(words, 3_100, 1)).toBeNull()
    expect(neighbouringSentenceMs(sentences, 0, 1)).toBe(10_000)
  })

  it('goes back to the start of the sentence, or to the one before when that has only just begun', () => {
    expect(neighbouringSentenceMs(sentences, 17_000, -1)).toBe(14_000)
    expect(neighbouringSentenceMs(sentences, 14_500, -1)).toBe(10_000)
    expect(neighbouringSentenceMs(sentences, 10_500, -1)).toBeNull()
  })
})
