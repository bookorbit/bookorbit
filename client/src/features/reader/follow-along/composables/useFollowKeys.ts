import type { Ref } from 'vue'
import { SPEED_KEY_STEP } from '@/features/audio-player/lib/player-options'

interface FollowKeyActions {
  isActive: Readonly<Ref<boolean>>
  toggle: () => void
  stepSentence: (direction: -1 | 1) => void
  changeSpeed: (by: number) => void
}

const CONTROLS = 'button, a[href], select, [role="button"], [role="slider"], [role="dialog"]'

/** The keys that drive the voice while the arrows go on turning pages. Returns true for a key it has dealt with. */
export function createFollowKeys({ isActive, toggle, stepSentence, changeSpeed }: FollowKeyActions) {
  const actions: Record<string, () => void> = {
    ' ': toggle,
    ',': () => stepSentence(-1),
    '.': () => stepSentence(1),
    '+': () => changeSpeed(SPEED_KEY_STEP),
    '=': () => changeSpeed(SPEED_KEY_STEP),
    '-': () => changeSpeed(-SPEED_KEY_STEP),
  }

  return function handleKey(event: KeyboardEvent): boolean {
    const action = isActive.value ? actions[event.key] : undefined
    if (!action || event.ctrlKey || event.metaKey || event.altKey || (event.key === ' ' && event.shiftKey)) return false
    // Space on a focused button presses that button.
    const target = (event.composedPath()[0] ?? event.target) as Element | null
    if (event.key === ' ' && target?.closest?.(CONTROLS)) return true
    event.preventDefault()
    action()
    return true
  }
}
