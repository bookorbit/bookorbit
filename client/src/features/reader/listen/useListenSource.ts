import { computed } from 'vue'
import { useTtsPlayer } from '@/features/tts/composables/useTtsPlayer'
import type { ListenSource, RelocationSource } from './listen-source'

/** The one voice the reader's listen button drives: the first of `sources` that can speak for this book. */
export function useListenSource(sources: readonly ListenSource[]) {
  const { primeAudioContext } = useTtsPlayer()
  const current = computed(() => sources.find(({ isAvailable }) => isAvailable.value) ?? null)
  const isRecorded = computed(() => current.value?.isRecorded ?? false)
  const isSpeaking = computed(() => sources.some((source) => source.isSpeaking.value))
  const holdsPlace = computed(() => sources.some((source) => source.holdsPlace.value))
  const pageLock = computed(() => sources.find((source) => source.pageLock?.value)?.pageLock?.value ?? null)

  /** Waits only when a source does not know yet. Browsers grant sound on the press itself, so it is claimed first. */
  function settle(): Promise<unknown> | undefined {
    const pending = sources.flatMap((source) => source.prepare?.() ?? [])
    if (pending.length === 0) return undefined
    primeAudioContext()
    return Promise.all(pending)
  }

  async function toggle() {
    const pending = settle()
    if (pending) await pending
    await current.value?.toggle()
  }

  async function playFrom(range: Range | null) {
    const pending = settle()
    if (pending) await pending
    await current.value?.playFrom(range)
  }

  function pageTurnedByHand() {
    for (const source of sources) source.pageTurnedByHand?.()
  }

  function relocationSource(): RelocationSource {
    return current.value?.relocationSource?.() ?? 'text'
  }

  return { isRecorded, isSpeaking, holdsPlace, pageLock, toggle, playFrom, pageTurnedByHand, relocationSource }
}
