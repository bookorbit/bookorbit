import cronstrue from 'cronstrue'
import { activeClockFormat } from '@/i18n/clock-format'

function uses24HourClock(locale: string): boolean {
  const clockFormat = activeClockFormat()
  if (clockFormat) return clockFormat === '24h'
  const browserTimeFormat = new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).resolvedOptions()
  const localeTimeFormat = new Intl.DateTimeFormat(locale, { hour: 'numeric' }).resolvedOptions()
  const browserLanguage = new Intl.Locale(browserTimeFormat.locale).language
  const localeLanguage = new Intl.Locale(localeTimeFormat.locale).language
  return (browserLanguage === localeLanguage ? browserTimeFormat : localeTimeFormat).hour12 === false
}

export function parseCronToHuman(cron: string | null | undefined, locale: string): string | null {
  if (!cron) return null
  try {
    return cronstrue.toString(cron, { use24HourTimeFormat: uses24HourClock(locale), verbose: false })
  } catch {
    return cron
  }
}
