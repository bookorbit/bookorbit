import { ref } from 'vue'
import { CLOCK_FORMATS, type ClockFormat } from '@bookorbit/types'

/** The signed-in account's choice, kept in step by useAuth. Null is Automatic: the interface language decides. */
const clockFormat = ref<ClockFormat | null>(null)

/** The server stores whatever a client wrote under the key, so anything unknown reads as Automatic. */
export function parseClockFormat(value: unknown): ClockFormat | null {
  return CLOCK_FORMATS.find((format) => format === value) ?? null
}

export function setClockFormat(value: unknown): void {
  clockFormat.value = parseClockFormat(value)
}

export function activeClockFormat(): ClockFormat | null {
  return clockFormat.value
}

/** Adds the account's clock to options that show an hour, unless the caller already fixed one. */
export function withClockFormat(options: Intl.DateTimeFormatOptions): Intl.DateTimeFormatOptions {
  const showsHour = options.hour !== undefined || options.timeStyle !== undefined
  if (!showsHour || options.hourCycle !== undefined || options.hour12 !== undefined) return options
  if (clockFormat.value === '24h') return { ...options, hourCycle: 'h23' }
  if (clockFormat.value === '12h') return { ...options, hour12: true }
  return options
}
