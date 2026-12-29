import { computed, onUnmounted, ref, watch, type Ref } from 'vue'

const AUTO_HIDE_DELAY_MS = 2500
// The toolbar is 44px tall; the margin below it keeps it up while the pointer drifts off its edge.
const TOP_ZONE_PX = 80

export function usePdfFullscreenChrome(isFullscreen: Readonly<Ref<boolean>>, hasOpenUi: Readonly<Ref<boolean>>) {
  const pinned = ref(false)
  const visible = ref(true)
  const pointerInTopZone = ref(false)
  let hideTimer: ReturnType<typeof setTimeout> | null = null

  const canAutoHide = computed(() => isFullscreen.value && !pinned.value && !hasOpenUi.value && !pointerInTopZone.value)

  function clearHideTimer() {
    if (!hideTimer) return
    clearTimeout(hideTimer)
    hideTimer = null
  }

  function scheduleHide() {
    clearHideTimer()
    if (!canAutoHide.value) return
    hideTimer = setTimeout(() => {
      visible.value = false
      hideTimer = null
    }, AUTO_HIDE_DELAY_MS)
  }

  function reveal() {
    visible.value = true
    scheduleHide()
  }

  function revealFromTop(clientY: number) {
    if (clientY <= TOP_ZONE_PX) reveal()
  }

  function trackPointer(clientY: number) {
    pointerInTopZone.value = clientY <= TOP_ZONE_PX
    if (pointerInTopZone.value) reveal()
  }

  function togglePinned() {
    pinned.value = !pinned.value
    reveal()
  }

  // Entering or leaving fullscreen moves the viewport under a resting pointer, so the last position is stale.
  watch(isFullscreen, () => {
    pointerInTopZone.value = false
  })

  watch([isFullscreen, hasOpenUi, pinned, pointerInTopZone], () => {
    visible.value = true
    scheduleHide()
  })

  onUnmounted(clearHideTimer)

  return { pinned, visible, reveal, revealFromTop, trackPointer, togglePinned }
}
