import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

const slots = ref(0)
const fullPlayers = ref(0)

/**
 * Where the app shows what is playing. The app shell's slot hosts one bar (the audiobook, else text to
 * speech, else read-along); pages without the shell, such as the readers, fall back to floating bars.
 */
export function useNowPlayingSlot() {
  return {
    slotMounted: computed(() => slots.value > 0),
    fullPlayerOpen: computed(() => fullPlayers.value > 0),
  }
}

export function registerNowPlayingSlot() {
  onMounted(() => slots.value++)
  onBeforeUnmount(() => slots.value--)
}

export function registerFullPlayer() {
  onMounted(() => fullPlayers.value++)
  onBeforeUnmount(() => fullPlayers.value--)
}

const CLEARANCE_VAR = '--now-playing-clearance'

/** Keeps toasts above a bar at the bottom of the window. */
export function setNowPlayingClearance(element: HTMLElement | null) {
  if (typeof document === 'undefined') return
  if (!element) {
    document.documentElement.style.setProperty(CLEARANCE_VAR, '0px')
    return
  }
  const rect = element.getBoundingClientRect()
  const clearance = rect.height > 0 ? Math.max(0, Math.ceil(window.innerHeight - rect.top + 12)) : 0
  document.documentElement.style.setProperty(CLEARANCE_VAR, `${clearance}px`)
}
