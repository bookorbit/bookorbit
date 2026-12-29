import { afterEach, describe, expect, it, vi } from 'vitest'
import { computed } from 'vue'
import { setI18nLocale } from '@/i18n'
import { formatBytes } from '@/lib/formatting'
import { setClockFormat } from './clock-format'
import {
  formatCompactNumber,
  formatConjunctionList,
  formatDate,
  formatDateRange,
  formatLanguageName,
  formatListParts,
  formatNumber,
} from './formatters'

describe('locale formatters', () => {
  afterEach(async () => {
    await setI18nLocale('en')
  })

  it('formats numbers with the active BookOrbit locale', async () => {
    await setI18nLocale('en')
    expect(formatNumber(1234.5)).toBe('1,234.5')

    await setI18nLocale('nl')
    expect(formatNumber(1234.5)).toBe('1.234,5')
  })

  it('shortens counts for badges once they reach a thousand', async () => {
    await setI18nLocale('en')
    expect(formatCompactNumber(999)).toBe('999')
    expect(formatCompactNumber(1000)).toBe('1K')
    expect(formatCompactNumber(1234)).toBe('1.2K')
    expect(formatCompactNumber(12345)).toBe('12K')
    expect(formatCompactNumber(1200000)).toBe('1.2M')

    await setI18nLocale('nl')
    expect(formatCompactNumber(1234)).toBe('1,2K')
  })

  it('formats dates with the active BookOrbit locale', async () => {
    const date = new Date('2026-01-15T12:00:00Z')

    await setI18nLocale('en')
    expect(formatDate(date, { month: 'long', timeZone: 'UTC' })).toBe('January')

    await setI18nLocale('nl')
    expect(formatDate(date, { month: 'long', timeZone: 'UTC' })).toBe('januari')
  })

  it('formats language codes and safely preserves custom language values', async () => {
    await setI18nLocale('en')
    expect(formatLanguageName('de')).toBe('German')
    expect(formatLanguageName('Custom language')).toBe('Custom language')
  })

  it('formats file sizes with localized decimals and unit names', async () => {
    await setI18nLocale('en')
    expect(formatBytes(1536)).toBe('1.5 kB')
    expect(formatBytes(0)).toBe('0 byte')
    expect(formatBytes(null)).toBe('-')
    expect(formatBytes('42000000')).toBe('40.1 MB')

    await setI18nLocale('nl')
    expect(formatBytes(1536)).toBe('1,5 kB')
  })

  it('splits a sentence list into items and the locale joining words', async () => {
    await setI18nLocale('en')
    expect(formatListParts(['Comics', 'Novels', 'PDFs'])).toEqual([
      { type: 'element', value: 'Comics' },
      { type: 'literal', value: ', ' },
      { type: 'element', value: 'Novels' },
      { type: 'literal', value: ', and ' },
      { type: 'element', value: 'PDFs' },
    ])

    await setI18nLocale('nl')
    expect(
      formatListParts(['Comics', 'Novels'])
        .map((part) => part.value)
        .join(''),
    ).toBe('Comics en Novels')
  })

  it('joins a list in another language than the page', async () => {
    await setI18nLocale('en')
    expect(formatConjunctionList(['Comics', 'Novels'])).toBe('Comics and Novels')
    expect(formatConjunctionList(['Comics', 'Novels'], 'nl')).toBe('Comics en Novels')
  })
})

describe('clock format', () => {
  const midnight = new Date('2026-01-15T00:05:00Z')
  const afternoon = new Date('2026-01-15T14:05:00Z')
  const time: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }

  afterEach(async () => {
    setClockFormat(null)
    vi.restoreAllMocks()
    await setI18nLocale('en')
  })

  it.each([null, undefined, 'auto', '24H', 24])('leaves the clock to the interface language for %s', async (value) => {
    setClockFormat(value)
    await setI18nLocale('en')
    expect(formatDate(afternoon, time)).toBe('2:05 PM')

    await setI18nLocale('nl')
    expect(formatDate(afternoon, time)).toBe('14:05')
  })

  it('writes a 24-hour clock whatever the interface language', () => {
    setClockFormat('24h')
    expect(formatDate(afternoon, time)).toBe('14:05')
    expect(formatDate(afternoon, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' })).toBe('Jan 15, 2026, 14:05')
  })

  it('writes midnight as 00:05, never 24:05', () => {
    setClockFormat('24h')
    expect(formatDate(midnight, time)).toBe('00:05')
    expect(formatDate(midnight, { ...time, hour: '2-digit' })).toBe('00:05')
  })

  it('writes a 12-hour clock whatever the interface language', async () => {
    await setI18nLocale('nl')
    setClockFormat('12h')
    expect(formatDate(afternoon, time)).toBe('2:05 p.m.')
    expect(formatDate(midnight, time)).toBe('12:05 a.m.')
  })

  it('applies to both ends of a range', () => {
    setClockFormat('24h')
    expect(formatDateRange(midnight, afternoon, time)).toBe('00:05-14:05')
  })

  it.each(['12h', '24h'])('leaves dates without a time alone on %s', (value) => {
    const automatic = formatDate(afternoon, { dateStyle: 'full', timeZone: 'UTC' })
    const monthOnly = formatDate(afternoon, { month: 'long', timeZone: 'UTC' })
    setClockFormat(value)
    expect(formatDate(afternoon, { dateStyle: 'full', timeZone: 'UTC' })).toBe(automatic)
    expect(formatDate(afternoon, { month: 'long', timeZone: 'UTC' })).toBe(monthOnly)
  })

  it('keeps a clock the caller fixed itself', () => {
    setClockFormat('12h')
    expect(formatDate(afternoon, { ...time, hourCycle: 'h23' })).toBe('14:05')
    setClockFormat('24h')
    expect(formatDate(afternoon, { ...time, hour12: true })).toBe('2:05 PM')
  })

  it('updates a time already on screen', () => {
    const shown = computed(() => formatDate(afternoon, time))
    expect(shown.value).toBe('2:05 PM')
    setClockFormat('24h')
    expect(shown.value).toBe('14:05')
    setClockFormat(null)
    expect(shown.value).toBe('2:05 PM')
  })

  it('keeps one formatter per clock and reuses it', () => {
    const options: Intl.DateTimeFormatOptions = { ...time, second: '2-digit' }
    const create = vi.spyOn(Intl, 'DateTimeFormat')
    for (const value of [null, '24h', '12h', null, '24h', '12h']) {
      setClockFormat(value)
      formatDate(afternoon, options)
    }
    expect(create).toHaveBeenCalledTimes(3)
  })
})
