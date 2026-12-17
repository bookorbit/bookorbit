import { useI18n } from 'vue-i18n'
import { formatDate, formatNumber, formatPercent } from '@/i18n/formatters'
import { formatClock, hoursAndMinutes } from '../lib/timeline'

/** The player's numbers in the reader's language: lengths, speeds, percentages and dates. */
export function usePlayerFormat() {
  const { t } = useI18n()

  function length(seconds: number): string {
    const { hours, minutes } = hoursAndMinutes(seconds)
    return hours > 0
      ? t('audioPlayer.time.hoursMinutes', { hours: formatNumber(hours), minutes: formatNumber(minutes) })
      : t('audioPlayer.time.minutes', { minutes: formatNumber(minutes) })
  }

  function speed(value: number): string {
    return t('audioPlayer.speed.value', { speed: formatNumber(value, { maximumFractionDigits: 2 }) })
  }

  function percent(fraction: number): string {
    return formatPercent(fraction)
  }

  function day(date: Date): string {
    return formatDate(date, { weekday: 'short', month: 'short', day: 'numeric' })
  }

  return { clock: formatClock, length, speed, percent, day }
}
