import { computed, shallowRef } from 'vue'
import type { NarrationChapterTimings, NarrationTimings } from '@bookorbit/types'
import { api } from '@/lib/api'
import { writtenOrder } from '../lib/unit-at-range'

/** How long a chapter that could not be fetched is left alone. */
const RETRY_AFTER_MS = 10_000

export interface NarratedChapter extends NarrationChapterTimings {
  /** The units in the order they are written; they are listed in the order they are spoken. */
  written: readonly number[]
}

async function fetchJson<T>(url: string): Promise<T | null> {
  try {
    const res = await api(url)
    return res.ok ? ((await res.json()) as T) : null
  } catch {
    return null
  }
}

/** Which stretch of this EPUB is spoken when in the book's audiobook: an overview, then each chapter as it is needed. */
export function useNarrationTimings(bookId: number, fileId: number) {
  const url = `/api/v1/books/${bookId}/narration-timings`
  const timings = shallowRef<NarrationTimings | null>(null)
  const chapters = shallowRef(new Map<number, NarratedChapter>())
  const requests = new Map<number, Promise<NarratedChapter | null>>()
  let request: Promise<void> | null = null

  const isKnown = computed(() => timings.value !== null)
  const spans = computed(() => (timings.value?.status === 'ready' ? timings.value.spans : []))
  const syncsProgress = computed(() => timings.value?.status === 'ready' && timings.value.syncsProgress)

  function load(): Promise<void> {
    request ??= fetchJson<NarrationTimings>(`${url}?fileId=${fileId}`).then((answer) => {
      timings.value = answer ?? { status: 'none' }
    })
    return request
  }

  async function fetchChapter(sectionIndex: number): Promise<NarratedChapter | null> {
    const chapter = await fetchJson<NarrationChapterTimings>(`${url}/${sectionIndex}?fileId=${fileId}`)
    if (!chapter) {
      setTimeout(() => requests.delete(sectionIndex), RETRY_AFTER_MS)
      return null
    }
    const narrated = { ...chapter, written: writtenOrder(chapter.cfis) }
    chapters.value = new Map(chapters.value).set(sectionIndex, narrated)
    return narrated
  }

  function loadChapter(sectionIndex: number): Promise<NarratedChapter | null> {
    const pending = requests.get(sectionIndex) ?? fetchChapter(sectionIndex)
    requests.set(sectionIndex, pending)
    return pending
  }

  return { isKnown, spans, syncsProgress, chapters, load, loadChapter }
}
