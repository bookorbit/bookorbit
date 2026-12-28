import { computed, onUnmounted, watch, type Ref } from 'vue'
import { toast } from 'vue-sonner'
import { useTtsKeyboard } from '@/features/tts/composables/useTtsKeyboard'
import type { TtsCurrentBook } from '@/features/tts/lib/tts-state'
import type { FoliateMediaOverlay } from '../epub/composables/useFoliate'
import { useMediaOverlay } from '../media-overlay/composables/useMediaOverlay'
import { useMediaOverlayPlaylist } from '../media-overlay/composables/useMediaOverlayPlaylist'
import { injectMediaOverlayHighlightCss, MEDIA_OVERLAY_DEFAULT_ACTIVE_CLASS } from '../media-overlay/lib/media-overlay-highlight'
import { mediaOverlayEntriesOverlapping } from '../media-overlay/lib/media-overlay-range'
import { mediaOverlayFragmentSeconds, resolveMediaOverlayResume, type MediaOverlayResumePosition } from '../media-overlay/lib/media-overlay-resume'
import { startMediaOverlayWithFallback } from '../media-overlay/lib/media-overlay-start'
import type { useReaderProgress } from '../shared/composables/useReaderProgress'
import type { ListenSource, RelocationSource } from './listen-source'
import { loadNarrationPlace, saveNarrationPlace } from './narration-place'

interface EmbeddedNarrationOptions {
  bookId: number
  fileId: number
  isEpub: boolean
  hasMediaOverlay: Readonly<Ref<boolean>>
  getMediaOverlay: () => FoliateMediaOverlay | null
  getMediaActiveClass: () => string | null
  getVisibleRange: () => Range | null
  progress: ReturnType<typeof useReaderProgress>
  describeBook: () => TtsCurrentBook | null
  /** Closes what covers the page before the voice starts. */
  clearPage: () => void
}

/** Plays the recording an EPUB carries inside itself (media overlays), sentence by sentence. */
export function useEmbeddedNarration({
  bookId,
  fileId,
  isEpub,
  hasMediaOverlay,
  getMediaOverlay,
  getMediaActiveClass,
  getVisibleRange,
  progress,
  describeBook,
  clearPage,
}: EmbeddedNarrationOptions) {
  const mediaOverlay = useMediaOverlay()
  const { allowsNarration, load: loadPlaylist } = useMediaOverlayPlaylist(bookId, fileId)
  let startId = 0

  const isAvailable = computed(() => isEpub && hasMediaOverlay.value && allowsNarration.value === true)
  /** Whether this EPUB is known to have no recording of its own, as far as it has been read. */
  const isAbsent = computed(() => !hasMediaOverlay.value || allowsNarration.value === false)
  const isSpeaking = computed(() => mediaOverlay.isActive.value && mediaOverlay.isPlaying.value)

  useTtsKeyboard(() => mediaOverlay.isActive.value, {
    togglePlayPause: mediaOverlay.toggle,
    prevBlock: mediaOverlay.prevSentence,
    nextBlock: mediaOverlay.nextSentence,
    increaseSpeed: mediaOverlay.increaseRate,
    decreaseSpeed: mediaOverlay.decreaseRate,
  })

  watch(hasMediaOverlay, (available) => {
    if (available && isEpub) void loadPlaylist()
  })

  function prepare() {
    return isEpub && hasMediaOverlay.value && allowsNarration.value === null ? loadPlaylist() : undefined
  }

  // A paused narration can still finish loading its page. Keep its relocations separate from
  // reading progress until the reader explicitly navigates, rather than relying on playback state.
  let relocatedBy: RelocationSource = 'text'

  watch(mediaOverlay.isPlaying, (playing) => {
    if (playing) relocatedBy = 'narration'
  })

  function pageTurnedByHand() {
    relocatedBy = 'text'
  }

  function getSavedPlace(): MediaOverlayResumePosition | null {
    if (progress.mediaOverlayFragment.value && progress.mediaOverlaySectionIndex.value !== null) {
      return { section: progress.mediaOverlaySectionIndex.value, fragment: progress.mediaOverlayFragment.value }
    }
    return null
  }

  function hasAnyServerProgress(): boolean {
    return (
      !!progress.cfi.value ||
      progress.pageNumber.value != null ||
      progress.percentage.value > 0 ||
      (progress.positionSeconds.value != null && progress.positionSeconds.value > 0) ||
      !!progress.mediaOverlayFragment.value ||
      progress.mediaOverlaySectionIndex.value != null
    )
  }

  async function resolveSavedPlace(): Promise<MediaOverlayResumePosition | null> {
    const current = getSavedPlace()
    if (current) return current

    if (progress.mediaOverlayFragment.value || (progress.positionSeconds.value != null && progress.positionSeconds.value > 0)) {
      const playlist = await loadPlaylist()
      if (playlist) {
        const resolved = resolveMediaOverlayResume(playlist, {
          fragment: progress.mediaOverlayFragment.value,
          sectionIndex: progress.mediaOverlaySectionIndex.value,
          positionSeconds: progress.positionSeconds.value,
        })
        if (resolved) {
          progress.setMediaOverlayProgress(resolved.fragment, resolved.section, progress.positionSeconds.value)
          saveNarrationPlace(fileId, resolved)
          return resolved
        }
      }
    }

    if (hasAnyServerProgress()) return null

    const local = loadNarrationPlace(fileId)
    if (local) progress.setMediaOverlayProgress(local.fragment, local.section)
    return local
  }

  /** Keeps the place just adopted from another device as this device's own. */
  function rememberSavedPlace() {
    const place = getSavedPlace()
    if (place) saveNarrationPlace(fileId, place)
  }

  // Persist the exact narrated sentence so playback can resume there after reload.
  watch([mediaOverlay.currentFragment, mediaOverlay.currentSectionIndex], ([fragment, section]) => {
    if (!mediaOverlay.isActive.value || !fragment || section === null) return
    relocatedBy = 'narration'
    saveNarrationPlace(fileId, { section, fragment })
    progress.setMediaOverlayProgress(fragment, section)
  })

  async function secondsAt(fragment: string, section: number | null): Promise<number | null> {
    const playlist = await loadPlaylist()
    return playlist ? mediaOverlayFragmentSeconds(playlist, fragment, section) : null
  }

  // The most recently loaded chapter document, used to re-mark the resume sentence
  // after narration stops (foliate clears its own highlight on stop).
  let chapterDoc: Document | null = null

  // The sentence statically highlighted to show where narration will resume from.
  // Tracked so it can be cleared once foliate takes over highlighting on play.
  let resumeHighlight: { el: Element; cls: string } | null = null

  function clearResumeHighlight() {
    if (resumeHighlight) {
      resumeHighlight.el.classList.remove(resumeHighlight.cls)
      resumeHighlight = null
    }
  }

  // On (re)load, mark the saved resume sentence in the freshly loaded chapter so the
  // user can see where playback will pick up. No-op while narration is active -
  // foliate owns the highlight then.
  function showResumeHighlight(doc: Document) {
    clearResumeHighlight()
    if (mediaOverlay.isActive.value) return
    const id = getSavedPlace()?.fragment.split('#')[1]
    if (!id) return
    const el = doc.getElementById(id)
    if (!el) return
    const cls = getMediaActiveClass() ?? MEDIA_OVERLAY_DEFAULT_ACTIVE_CLASS
    el.classList.add(cls)
    resumeHighlight = { el, cls }
  }

  function onChapterLoad(doc: Document) {
    chapterDoc = doc
    if (!getMediaOverlay()) return
    injectMediaOverlayHighlightCss(doc, getMediaActiveClass())
    showResumeHighlight(doc)
  }

  // When narration is stopped (mini player closed), foliate clears its highlight.
  // Re-mark the last sentence so the resume point stays visible.
  watch(
    () => mediaOverlay.isActive.value,
    (active, wasActive) => {
      if (wasActive && !active && chapterDoc) showResumeHighlight(chapterDoc)
    },
  )

  // Starts narration in `section` at the first <par> that `matches` accepts; if none
  // plays, it falls back to the start of the section instead of staying silent.
  async function begin(section: number, matches: ((item: { text: string }) => boolean) | null) {
    const id = ++startId
    const overlay = getMediaOverlay()
    if (!overlay) {
      toast.error('This book has no embedded narration')
      return
    }
    const book = describeBook()
    if (!book) return

    clearResumeHighlight()
    relocatedBy = 'narration'

    await mediaOverlay.start(
      overlay,
      () => startMediaOverlayWithFallback(overlay, section, matches, () => id === startId && mediaOverlay.isActive.value),
      book,
    )
  }

  async function toggle() {
    clearPage()
    if (mediaOverlay.isActive.value) {
      mediaOverlay.toggle()
      return
    }

    const saved = await resolveSavedPlace()
    if (saved) {
      await begin(saved.section, (item) => item.text === saved.fragment)
      return
    }

    // No saved sentence: start from the first narrated sentence on the current page.
    const visible = getVisibleRange()
    await begin(progress.sectionIndex.value, visible ? mediaOverlayEntriesOverlapping(visible) : null)
  }

  async function playFrom(range: Range | null) {
    clearPage()
    await begin(progress.sectionIndex.value, range ? mediaOverlayEntriesOverlapping(range) : null)
  }

  onUnmounted(() => {
    startId++
    mediaOverlay.stop()
  })

  const source: ListenSource = {
    isAvailable,
    isRecorded: true,
    isSpeaking,
    pageLock: computed(() => (isSpeaking.value ? 'Pause narration to navigate pages.' : null)),
    holdsPlace: mediaOverlay.isPlaying,
    prepare,
    toggle,
    playFrom,
    pageTurnedByHand,
    relocationSource: () => relocatedBy,
  }

  return {
    source,
    isAbsent,
    isActive: mediaOverlay.isActive,
    isPlaying: mediaOverlay.isPlaying,
    pause: mediaOverlay.pause,
    resume: mediaOverlay.resume,
    stop: mediaOverlay.stop,
    onChapterLoad,
    pageTurnedByHand,
    resolveSavedPlace,
    rememberSavedPlace,
    secondsAt,
  }
}
