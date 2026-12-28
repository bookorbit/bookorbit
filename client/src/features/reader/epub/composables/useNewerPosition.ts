import { onMounted, onUnmounted, readonly, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import type { NewerPosition, useReaderProgress } from '../../shared/composables/useReaderProgress'

const CHECK_INTERVAL_MS = 5000

interface NewerPositionOptions {
  progress: ReturnType<typeof useReaderProgress>
  /** False while the book opens, or while a voice decides the place. */
  canAsk: () => boolean
  isShowing: (cfi: string) => boolean
  goTo: (cfi: string) => Promise<unknown> | undefined
  goToFraction: (fraction: number) => void | Promise<void> | undefined
  narration: { isPlaying: Readonly<{ value: boolean }>; pause: () => void; resume: () => void }
  /** Lets go of the place a voice was keeping, before the page moves to the adopted one. */
  onLeave: () => void
  onAdopted: () => void
  onKept: () => void
}

/**
 * A reader left open while another device reads on would save its old page over the newer one at
 * its next turn. Coming back to the tab asks the server first, and the reader chooses, as on iOS.
 */
export function useNewerPosition({ progress, canAsk, isShowing, goTo, goToFraction, narration, onLeave, onAdopted, onKept }: NewerPositionOptions) {
  const { t } = useI18n()
  const position = ref<NewerPosition | null>(null)
  const localPercentage = ref(0)
  let lastCheckAt = 0
  let resumeNarrationAfterStay = false
  let askedOverNarration = false

  function ask(newer: NewerPosition) {
    localPercentage.value = progress.percentage.value
    position.value = newer
  }

  async function check() {
    if (document.visibilityState !== 'visible' || position.value || !canAsk()) return
    const now = Date.now()
    if (now - lastCheckAt < CHECK_INTERVAL_MS) return
    lastCheckAt = now
    const newer = await progress.checkForNewerPosition().catch(() => null)
    if (!newer || position.value) return
    // Listening on another device saves the sentence spoken, which this page may show already.
    if (typeof newer.data.cfi === 'string' && isShowing(newer.data.cfi)) progress.noteNewerPosition(newer)
    else ask(newer)
  }

  /** A narration save held back because another device sent narration well behind it: pause and ask. */
  function askOverNarration(newer: NewerPosition) {
    if (position.value) return
    askedOverNarration = true
    if (narration.isPlaying.value) {
      narration.pause()
      resumeNarrationAfterStay = true
    }
    ask(newer)
  }

  function follow() {
    const newer = position.value
    position.value = null
    resumeNarrationAfterStay = false
    askedOverNarration = false
    if (newer) void adopt(newer)
  }

  function stay() {
    const newer = position.value
    position.value = null
    if (newer) {
      void progress.keepCurrentPosition(newer, askedOverNarration ? 'narration' : 'text')
      onKept()
    }
    if (resumeNarrationAfterStay) narration.resume()
    resumeNarrationAfterStay = false
    askedOverNarration = false
  }

  async function adopt(newer: NewerPosition) {
    await progress.adoptNewerPosition(newer, async () => {
      onLeave()
      try {
        if (progress.cfi.value) await goTo(progress.cfi.value)
        else await goToFraction(newer.percentage / 100)
      } catch {
        toast.error(t('reader.toast.newerPositionError'))
      }
    })
    onAdopted()
  }

  function handleReturn() {
    void check()
  }

  onMounted(() => {
    document.addEventListener('visibilitychange', handleReturn)
    window.addEventListener('focus', handleReturn)
  })
  onUnmounted(() => {
    document.removeEventListener('visibilitychange', handleReturn)
    window.removeEventListener('focus', handleReturn)
  })

  return { position: readonly(position), localPercentage: readonly(localPercentage), askOverNarration, follow, stay }
}
