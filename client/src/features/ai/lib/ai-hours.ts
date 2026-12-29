import type { AiDailyHours } from '@bookorbit/types'

import { formatDate } from '@/i18n/formatters'

/** The allowed hours as they are being edited; the times are kept while `limited` is off, to switch back to. */
export interface HoursDraft {
  limited: boolean
  from: string
  to: string
}

/** What a feature without hours starts from: the night. */
const SUGGESTED: AiDailyHours = { from: '01:00', to: '07:00' }
const TIME_OF_DAY = /^([01]\d|2[0-3]):[0-5]\d$/

export function hoursDraft(hours: AiDailyHours | null | undefined): HoursDraft {
  return { limited: Boolean(hours), ...(hours ? { from: hours.from, to: hours.to } : SUGGESTED) }
}

/** `missing`: a time is not filled in. `same`: the hours would end when they begin. */
export function hoursProblem(draft: HoursDraft): 'missing' | 'same' | null {
  if (!draft.limited) return null
  if (!TIME_OF_DAY.test(draft.from) || !TIME_OF_DAY.test(draft.to)) return 'missing'
  return draft.from === draft.to ? 'same' : null
}

/** What the draft saves as; null for any time. */
export function draftedHours(draft: HoursDraft): AiDailyHours | null {
  return draft.limited ? { from: draft.from, to: draft.to } : null
}

/** `22:00` on the clock the reader chose. */
export function formatTimeOfDay(time: string): string {
  const [hour, minute] = time.split(':').map(Number)
  return formatDate(new Date(2000, 0, 1, hour, minute), { hour: 'numeric', minute: '2-digit' })
}

/**
 * When builds held by the allowed hours may start, for a sentence; null for a time that is missing,
 * unreadable or already past. The hours begin every day, so the time alone names the moment.
 */
export function buildsStartTime(value: string | null | undefined, now: Date = new Date()): string | null {
  if (!value) return null
  const date = new Date(value)
  if (Number.isNaN(date.getTime()) || date.getTime() <= now.getTime()) return null
  return formatDate(date, { hour: 'numeric', minute: '2-digit' })
}
