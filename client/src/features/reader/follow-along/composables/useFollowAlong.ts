import { until, useRafFn } from '@vueuse/core'
import { computed, ref, shallowRef, watch, type Ref } from 'vue'
import { useAudiobookPlayer } from '@/features/audio-player/composables/useAudiobookPlayer'
import type { RelocateDetail } from '../../epub/composables/useFoliate'
import type { ListenSource, RelocationSource } from '../../listen/listen-source'
import type { useReaderProgress } from '../../shared/composables/useReaderProgress'
import { createFollowKeys } from './useFollowKeys'
import { useFollowPage, type Passage } from './useFollowPage'
import { useNarrationPlaces } from './useNarrationPlaces'
import { useNarrationTimings } from './useNarrationTimings'

interface FollowAlongOptions {
  bookId: number
  fileId: number
  /** False for other formats, and for an EPUB that speaks for itself. */
  isWanted: Readonly<Ref<boolean>>
  /** Whether the book is open at its place, so the page may be turned. */
  isOpen: Readonly<Ref<boolean>>
  /** False in a peek, which leaves the reader's place alone. */
  trackingEnabled: Readonly<Ref<boolean>>
  getView: () => unknown
  progress: ReturnType<typeof useReaderProgress>
  /** Closes what covers the page before the voice starts. */
  clearPage: () => void
  /** Told when the voice takes over, and the time counts as listening. */
  onVoiceStarts: () => void
}

/** A paused player lands close to where it was sent, not exactly there. */
const WAITING_TOLERANCE_MS = 300

/**
 * Plays the book's separate audiobook over a plain EPUB: marks the sentence being spoken and turns the
 * pages with it. The app's audiobook player does the playing and the saving, and goes on without the reader.
 */
export function useFollowAlong(options: FollowAlongOptions) {
  const { bookId, isWanted, isOpen, trackingEnabled, progress, clearPage, onVoiceStarts } = options
  const player = useAudiobookPlayer()
  const timings = useNarrationTimings(bookId, options.fileId)
  const page = useFollowPage(options.getView)
  const places = useNarrationPlaces(timings, page)

  const isAvailable = computed(() => isWanted.value && isOpen.value && timings.spans.value.length > 0)
  const isLoaded = computed(() => player.session.value?.bookId === bookId && player.status.value === 'ready')
  const isSpeaking = computed(() => isAvailable.value && isLoaded.value && player.wantPlay.value)
  const movesTogether = computed(() => trackingEnabled.value && timings.syncsProgress.value)

  /** Whether the voice was heard since the reader opened. A book merely waiting in the player changes nothing. */
  const isEngaged = ref(false)
  /** Whether the reader turned away from the voice. While it speaks it goes on without the page; a paused one comes along. */
  const isAway = ref(false)
  /** What the voice is saying, or stopped at; null when nobody wrote it down, or the reader has read on from it. */
  const spoken = shallowRef<Passage | null>(null)
  /** Where the voice last stopped, for a reader who turns ahead and comes back. */
  let stopped: { passage: Passage; ms: number } | null = null
  /** Where the voice waits once a paused reader has read on; null while it stands at its last words. */
  let waitingMs: number | null = null
  let turnsByHand = 0
  let starting = false

  const nowMs = () => Math.round(player.livePosition() * 1000)
  const span = computed(() => places.spanAt(Math.round(player.position.value * 1000)))

  // ---- The voice moves ------------------------------------------------------------------------------

  function show(passage: Passage | null) {
    if (!passage) {
      page.clearMark()
      return
    }
    page.mark(passage)
    if (isAway.value) isAway.value = !page.beginsOnPage(passage)
    else if (!page.beginsOnPage(passage) && !page.hasSelection()) void turnToVoice(passage)
  }

  async function turnToVoice(passage: Passage) {
    await page.turnTo(passage)
    // A chapter that had to be loaded comes without the mark.
    if (spoken.value) page.mark(spoken.value)
  }

  function isWaiting(): boolean {
    if (waitingMs !== null && Math.abs(nowMs() - waitingMs) > WAITING_TOLERANCE_MS) waitingMs = null
    return waitingMs !== null
  }

  function follow() {
    if (!isEngaged.value || !isAvailable.value || page.isLeaving() || isWaiting()) return
    const passage = places.passageAt(nowMs())
    if (passage?.cfi === spoken.value?.cfi) return
    spoken.value = passage
    show(passage)
  }

  const ticker = useRafFn(follow, { immediate: false })
  // Animation frames stop in a hidden tab, and a paused player can still be moved; its clock tells of both.
  watch([player.position, timings.chapters], follow)
  watch(span, () => {
    if (isEngaged.value) void places.prepare(nowMs())
  })

  watch(
    isSpeaking,
    (speaking) => {
      if (!speaking) {
        ticker.pause()
        const passage = isLoaded.value ? places.lastPassageAt(nowMs()) : null
        stopped = passage && { passage, ms: nowMs() }
        return
      }
      isEngaged.value = true
      progress.cancelScheduledSave()
      onVoiceStarts()
      returnToVoice()
      ticker.resume()
    },
    { immediate: true },
  )

  watch(isLoaded, (loaded) => {
    if (loaded) return
    isEngaged.value = false
    isAway.value = false
    spoken.value = null
    page.clearMark()
  })

  watch(player.lastSave, (save) => {
    if (save?.bookId === bookId && movesTogether.value) progress.noteAudiobookSave(save.at)
  })

  /** Goes back to where the voice is and follows it again. */
  function returnToVoice() {
    isAway.value = false
    waitingMs = null
    spoken.value = null
    void places.prepare(nowMs())
    follow()
  }

  // ---- The page moves -------------------------------------------------------------------------------

  function onRelocate(detail: RelocateDetail) {
    if (!page.moved(detail) || page.isTurning() || detail.restoring || !isAvailable.value) return
    // The same place laid out anew, after a resize or a change of font.
    if (detail.reason === 'anchor') {
      if (isEngaged.value && !isAway.value && spoken.value && !page.touchesPage(spoken.value)) void turnToVoice(spoken.value)
      return
    }
    turnsByHand++
    isAway.value = !spoken.value || !page.touchesPage(spoken.value)
    if (isAway.value && isLoaded.value && !isSpeaking.value) void waitAtPage()
  }

  /** Has a paused book go on from the page its reader turned to, as the saved place does. */
  async function waitAtPage() {
    if (!movesTogether.value || player.peek.value) return
    if (stopped && page.touchesPage(stopped.passage)) {
      waitAt(stopped.ms, stopped.passage)
      return
    }
    const turn = turnsByHand
    const ms = await places.msAtPage(progress.sectionIndex.value)
    if (ms !== null && !isSpeaking.value && turn === turnsByHand) waitAt(ms, null)
  }

  function waitAt(ms: number, passage: Passage | null) {
    isAway.value = false
    waitingMs = ms
    spoken.value = passage
    if (passage) page.mark(passage)
    else page.clearMark()
    player.movePaused(ms / 1000)
  }

  /** The reader chose this place over another device's, which answers the audiobook player's own question too. */
  function keepPlace() {
    if (isLoaded.value) player.dismissHandoff()
  }

  /** While the voice leads, saving the audiobook's place moves this EPUB's too. */
  function relocationSource(): RelocationSource {
    const voiceLeads = isSpeaking.value || (isEngaged.value && page.isTurning())
    return voiceLeads && movesTogether.value && span.value?.hasText ? 'audiobook' : 'text'
  }

  // ---- Controls -------------------------------------------------------------------------------------

  async function start(play: () => Promise<void> | void) {
    if (starting) return
    starting = true
    try {
      clearPage()
      await player.open(bookId, null, { peek: !trackingEnabled.value })
      // The app may have been bringing this very book back when the button was pressed.
      await until(player.status).not.toBe('loading')
      if (isLoaded.value) await play()
    } finally {
      starting = false
    }
  }

  function playFromMs(ms: number | null) {
    if (ms === null) player.play()
    else player.playFrom(ms / 1000)
  }

  /** Goes on from where the book stopped when that is on the page, and otherwise from the top of the page. */
  async function playFromPage() {
    await places.prepare(nowMs())
    const last = places.lastPassageAt(nowMs())
    if (last && page.touchesPage(last)) player.play()
    else playFromMs(await places.msAtPage(progress.sectionIndex.value))
  }

  async function toggle() {
    if (isSpeaking.value) player.pause()
    else await start(playFromPage)
  }

  async function playFrom(range: Range | null) {
    await start(async () => {
      if (!range) return playFromPage()
      playFromMs(await places.msAtSelection(progress.sectionIndex.value, range))
      returnToVoice()
    })
  }

  async function stepSentence(direction: -1 | 1) {
    const ms = await places.neighbourMs(nowMs(), direction)
    if (ms === null) return
    player.seekTo(ms / 1000)
    returnToVoice()
  }

  const handleKey = createFollowKeys({
    isActive: computed(() => isAvailable.value && isEngaged.value),
    toggle: player.toggle,
    stepSentence: (direction) => void stepSentence(direction),
    changeSpeed: (by) => player.setSpeed(player.speed.value + by),
  })

  function prepare() {
    return isWanted.value && !timings.isKnown.value ? timings.load() : undefined
  }

  const source: ListenSource = {
    isAvailable,
    isRecorded: true,
    isSpeaking,
    holdsPlace: isSpeaking,
    prepare,
    toggle,
    playFrom,
    relocationSource,
  }

  return {
    source,
    isAvailable,
    isSpeaking,
    isEngaged,
    isAway: computed(() => isSpeaking.value && isAway.value),
    prepare,
    onRelocate,
    keepPlace,
    returnToVoice,
    handleKey,
  }
}
