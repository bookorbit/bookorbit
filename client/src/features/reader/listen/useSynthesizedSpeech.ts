import { computed, nextTick, onUnmounted, ref, watch, type Ref } from 'vue'
import { toast } from 'vue-sonner'
import { getProviders, getVoices } from '@/features/tts/api/tts.api'
import { useFoliateTts } from '@/features/tts/composables/useFoliateTts'
import { useTtsMiniPlayerUi } from '@/features/tts/composables/useTtsMiniPlayerUi'
import { useTtsPlayer } from '@/features/tts/composables/useTtsPlayer'
import { useTtsPosition } from '@/features/tts/composables/useTtsPosition'
import { useTtsPreferences } from '@/features/tts/composables/useTtsPreferences'
import type { TtsCurrentBook } from '@/features/tts/lib/tts-state'
import type { ListenSource } from './listen-source'

interface SynthesizedSpeechOptions {
  bookId: number
  fileId: number
  isEpub: boolean
  sectionIndex: Readonly<Ref<number>>
  goToSection: (section: number) => Promise<unknown> | undefined
  describeBook: () => TtsCurrentBook | null
  /** Closes what covers the page before the voice starts. */
  clearPage: () => void
}

/** Reads the book in a synthesized voice, paragraph by paragraph. */
export function useSynthesizedSpeech({ bookId, fileId, isEpub, sectionIndex, goToSection, describeBook, clearPage }: SynthesizedSpeechOptions) {
  const {
    foliateReady,
    setFoliateSource,
    clearFoliateSource,
    getServerTextBlocks,
    getVisibleRange,
    getBlockIndexForRange,
    highlightBlock,
    showResumeHighlightFromCfi,
    showResumeHighlightFromBlock,
    clearHighlight,
  } = useFoliateTts()
  const player = useTtsPlayer()
  const { currentBlockIndex, currentChapterIndex } = player
  const { setExpanded: setMiniPlayerExpanded } = useTtsMiniPlayerUi()
  const { loadBookPreferences, loadUserPreferences, defaultProviderId, defaultVoiceId, defaultSpeed } = useTtsPreferences()
  const position = useTtsPosition()

  const isActive = computed(() => player.isActive.value && player.currentBook.value?.bookFileId === fileId)
  const showResumePrompt = ref(false)
  const clearingSavedPosition = ref(false)
  const savedChapterIndex = computed(() => position.savedPosition.value?.chapterIndex ?? null)
  const pendingChapterNavigation = ref<number | null>(null)

  function applySavedHighlight() {
    if (!isEpub) return
    if (!foliateReady.value || isActive.value) return
    const saved = position.savedPosition.value
    if (!saved?.cfi) return

    // Clear any stale TTS marker before applying the current saved one.
    clearHighlight()

    if (showResumeHighlightFromCfi(saved.cfi)) return

    const match = /^tts:(\d+):(\d+)$/.exec(saved.cfi)
    if (!match) return
    void showResumeHighlightFromBlock(parseInt(match[1]!, 10), parseInt(match[2]!, 10), sectionIndex.value)
  }

  function syncHighlightToCurrentBlock() {
    if (currentChapterIndex.value !== sectionIndex.value) {
      clearHighlight()
      return
    }
    highlightBlock(currentBlockIndex.value)
  }

  // Re-run the highlight sync whenever TTS becomes active, the chapter document
  // reloads (foliateReady toggles), or the visible chapter changes. sectionIndex
  // only changes on chapter boundaries, so this also catches the moment a TTS
  // chapter navigation settles.
  watch([isActive, foliateReady, sectionIndex], () => {
    if (!isActive.value || !foliateReady.value) {
      pendingChapterNavigation.value = null
      return
    }
    syncHighlightToCurrentBlock()
  })

  watch([foliateReady, isActive, sectionIndex, () => position.savedPosition.value?.cfi], ([ready, active, , savedCfi], previous) => {
    if (!ready || active || !savedCfi) return
    // On explicit TTS stop/close, keep the current sentence highlight in place
    // instead of immediately re-resolving from persisted state.
    const wasActive = previous?.[1] ?? false
    if (wasActive && !active) return
    applySavedHighlight()
  })

  // Keep the Foliate overlay in lockstep with TTS block changes.
  watch([currentChapterIndex, currentBlockIndex], async ([chapterIdx]) => {
    if (!isActive.value || !foliateReady.value) return

    // Keep the visual reader chapter aligned with the TTS chapter before
    // highlighting; otherwise chapter rollover can jump backwards. The highlight
    // for the new chapter is applied by the foliateReady/sectionIndex watcher
    // once navigation settles and the new document's block ranges are ready.
    if (sectionIndex.value !== chapterIdx) {
      if (pendingChapterNavigation.value !== chapterIdx) {
        pendingChapterNavigation.value = chapterIdx
        await goToSection(chapterIdx)
      }
      return
    }
    pendingChapterNavigation.value = null
    syncHighlightToCurrentBlock()
  })

  /**
   * Nothing is narrated until a provider is configured, so an unset preference falls through to
   * whichever provider the server lists first rather than to a built-in default.
   */
  async function resolveProviderAndVoice() {
    const effectivePrefs = await loadBookPreferences(bookId)
    const speed = effectivePrefs.speed ?? defaultSpeed.value ?? 1.0
    const providerId = effectivePrefs.providerId ?? defaultProviderId.value ?? (await firstAvailableProviderId())
    if (!providerId) return { providerId: '', voiceId: '', speed }

    let voiceId = effectivePrefs.voiceId ?? defaultVoiceId.value ?? ''
    if (!voiceId.trim()) {
      const voices = await getVoices(providerId)
      voiceId = voices[0]?.id ?? ''
    }
    return { providerId, voiceId, speed }
  }

  async function firstAvailableProviderId(): Promise<string | null> {
    const providers = await getProviders().catch(() => [])
    return providers[0]?.id ?? null
  }

  async function begin(chapterIndex: number, blockIndex: number, failure = 'Failed to start TTS playback') {
    const book = describeBook()
    if (!book) return
    try {
      const { providerId, voiceId, speed } = await resolveProviderAndVoice()
      if (!voiceId.trim()) {
        toast.error('No TTS voices are available for the selected provider')
        return
      }
      await player.startPlayback(book, providerId, voiceId, speed, (chapter) => getServerTextBlocks(fileId, chapter), chapterIndex, blockIndex)
    } catch {
      toast.error(failure)
    }
  }

  // Map a range directly to its paragraph index. The block ranges come from the
  // same segmentation the server uses, so this index matches the audio block
  // exactly - no fuzzy text matching.
  function beginAt(range: Range | null) {
    return begin(sectionIndex.value, Math.max(0, getBlockIndexForRange(range)))
  }

  async function playFrom(range: Range | null) {
    player.primeAudioContext()
    await beginAt(range)
  }

  async function playFromCurrentPage() {
    player.primeAudioContext()
    showResumePrompt.value = false
    // The range cached from the last relocate event is the most reliable source
    // of the currently visible position; map it to its paragraph index.
    await beginAt(getVisibleRange())
  }

  async function toggle() {
    player.primeAudioContext()
    clearPage()

    if (isActive.value) {
      setMiniPlayerExpanded(true)
      return
    }

    await position.loadPosition(fileId)
    if (position.savedPosition.value?.cfi) {
      showResumePrompt.value = true
      await nextTick()
      applySavedHighlight()
      return
    }

    await playFromCurrentPage()
  }

  async function resumeSaved() {
    player.primeAudioContext()
    showResumePrompt.value = false
    const saved = position.savedPosition.value
    if (!saved) {
      await toggle()
      return
    }
    const match = /^tts:(\d+):(\d+)$/.exec(saved.cfi)
    const chapterIndex = match ? parseInt(match[1]!, 10) : (saved.chapterIndex ?? sectionIndex.value)
    await begin(chapterIndex, match ? parseInt(match[2]!, 10) : 0, 'Failed to resume TTS playback')
  }

  function dismissResumePrompt() {
    showResumePrompt.value = false
    clearHighlight()
  }

  async function clearSavedPosition() {
    if (clearingSavedPosition.value) return
    clearingSavedPosition.value = true
    try {
      await position.clearPosition(fileId)
      dismissResumePrompt()
    } catch {
      toast.error('Failed to clear saved TTS position')
    } finally {
      clearingSavedPosition.value = false
    }
  }

  /** Load saved TTS position and show its marker immediately on open. */
  async function showSavedPosition() {
    if (!isEpub) return
    await position.loadPosition(fileId)
    if (!position.hasSavedPosition.value) return
    await nextTick()
    applySavedHighlight()
  }

  function loadPreferences() {
    if (isEpub) void loadUserPreferences().catch(() => {})
  }

  onUnmounted(clearFoliateSource)

  const source: ListenSource = {
    isAvailable: ref(isEpub),
    isRecorded: false,
    isSpeaking: isActive,
    pageLock: computed(() => (isActive.value && player.playbackState.value === 'playing' ? 'Pause TTS playback to navigate pages.' : null)),
    holdsPlace: isActive,
    toggle,
    playFrom,
  }

  return {
    source,
    isActive,
    showResumePrompt,
    savedChapterIndex,
    clearingSavedPosition,
    onChapterLoad: setFoliateSource,
    getVisibleRange,
    loadPreferences,
    showSavedPosition,
    resumeSaved,
    playFromCurrentPage,
    dismissResumePrompt,
    clearSavedPosition,
  }
}
