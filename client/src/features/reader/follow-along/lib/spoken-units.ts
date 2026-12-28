import type { NarrationChapterTimings, NarrationSpan } from '@bookorbit/types'

/** How long the last words stay marked once they are spoken, so a breath between sentences does not blink. */
const LINGER_MS = 1500
/** Going back a sentence this soon after it began means the one before it. */
const RESTART_MS = 1500

/** The last of `starts`, which ascend, at or before `ms`; -1 before the first. */
function lastStartedAt(count: number, startOf: (index: number) => number, ms: number): number {
  let low = 0
  let high = count
  while (low < high) {
    const middle = (low + high) >> 1
    if (startOf(middle) <= ms) low = middle + 1
    else high = middle
  }
  return low - 1
}

/** Where in `spans` the voice is, or was last; -1 before the first one. */
export function spanIndexAt(spans: readonly NarrationSpan[], ms: number): number {
  return lastStartedAt(spans.length, (index) => spans[index]!.startMs, ms)
}

/** The last sentence, or word, begun by `ms`; null before the first one. */
export function lastUnitIndexAt({ startsMs }: NarrationChapterTimings, ms: number): number | null {
  const index = lastStartedAt(startsMs.length, (i) => startsMs[i]!, ms)
  return index >= 0 ? index : null
}

/** The sentence, or word, being spoken; null in a stretch nobody wrote down, such as opening credits. */
export function unitIndexAt(chapter: NarrationChapterTimings, ms: number): number | null {
  const index = lastUnitIndexAt(chapter, ms)
  return index !== null && ms < chapter.endsMs[index]! + LINGER_MS ? index : null
}

const sentenceCount = ({ sentences, startsMs }: NarrationChapterTimings) => sentences?.length ?? startsMs.length
const sentenceStart = ({ sentences, startsMs }: NarrationChapterTimings, sentence: number) => startsMs[sentences ? sentences[sentence]! : sentence]!

/** When the sentence holding this unit begins. */
export function sentenceStartMs(chapter: NarrationChapterTimings, unit: number): number {
  if (!chapter.sentences) return chapter.startsMs[unit]!
  const sentence = lastStartedAt(chapter.sentences.length, (index) => chapter.sentences![index]!, unit)
  return chapter.startsMs[sentence < 0 ? unit : chapter.sentences[sentence]!]!
}

/** When the sentence before (-1) or after (1) the voice begins; null when the chapter has none that way. */
export function neighbouringSentenceMs(chapter: NarrationChapterTimings, ms: number, direction: -1 | 1): number | null {
  const count = sentenceCount(chapter)
  const spoken = lastStartedAt(count, (index) => sentenceStart(chapter, index), direction === 1 ? ms : ms - RESTART_MS)
  const target = direction === 1 ? spoken + 1 : spoken
  return target >= 0 && target < count ? sentenceStart(chapter, target) : null
}
