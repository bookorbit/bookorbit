import { nextTick, type Ref } from 'vue'
import { addDays } from '@/features/statistics/shared/lib/format'

const STEPS: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }

/** Arrow keys walk the calendar's days, and Home and End go to its ends, so Tab passes it in one stop instead of hundreds. */
export function useCalendarKeys(options: {
  root: Ref<HTMLElement | null>
  first: () => string
  last: () => string
  /** Puts `day` on screen, turning the page when it lies on another one. */
  show: (day: string) => void
}) {
  return async function handleKeydown(event: KeyboardEvent) {
    const from = (event.target as HTMLElement).dataset?.calendarDay
    const end = event.key === 'Home' ? options.first() : event.key === 'End' ? options.last() : null
    const step = STEPS[event.key] ?? 0
    if (!from || (!step && !end)) return
    event.preventDefault()
    const sideways = step === 1 || step === -1
    const rtl = sideways && options.root.value !== null && getComputedStyle(options.root.value).direction === 'rtl'
    const next = end ?? addDays(from, rtl ? -step : step)
    if (next < options.first() || next > options.last()) return
    options.show(next)
    await nextTick()
    options.root.value?.querySelector<HTMLElement>(`[data-calendar-day="${next}"]`)?.focus({ preventScroll: true })
  }
}
