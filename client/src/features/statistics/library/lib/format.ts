import { i18n } from '@/i18n'
import { formatNumber } from '@/i18n/formatters'
import { formatSpan } from '../../shared/lib/format'

const BYTE_UNITS = ['byte', 'kilobyte', 'megabyte', 'gigabyte', 'terabyte', 'petabyte'] as const
const MEGABYTE = 1024 ** 2

function storageScale(bytes: number): { value: number; options: Intl.NumberFormatOptions } {
  const safe = Math.max(0, Number.isFinite(bytes) ? bytes : 0)
  // Megabytes at the least: a storage figure in kilobytes says nothing about a library.
  const index = safe < MEGABYTE ? 2 : Math.min(Math.floor(Math.log(safe) / Math.log(1024)), BYTE_UNITS.length - 1)
  const value = safe / 1024 ** index
  const digits = value === 0 ? 0 : index >= 3 ? (value >= 100 ? 0 : value >= 10 ? 1 : 2) : value >= 10 ? 0 : 1
  return {
    value,
    options: { style: 'unit', unit: BYTE_UNITS[index], unitDisplay: 'short', minimumFractionDigits: digits, maximumFractionDigits: digits },
  }
}

/** Storage the way the cards show it: 840 MB, 3.67 GB, 10.8 GB, 214 GB. */
export function formatStorage(bytes: number): string {
  const { value, options } = storageScale(bytes)
  return formatNumber(value, options)
}

export interface StoragePart {
  text: string
  /** The unit, which the band draws small. */
  unit: boolean
}

/** `formatStorage` split into its number and its unit, in the locale's order. */
export function storageParts(bytes: number): StoragePart[] {
  const { value, options } = storageScale(bytes)
  const parts = new Intl.NumberFormat(String(i18n.global.locale.value), options).formatToParts(value)
  const result: StoragePart[] = []
  for (const part of parts) {
    const unit = part.type === 'unit'
    const last = result.at(-1)
    if (part.type === 'literal' && last) last.text += part.value
    else if (last && last.unit === unit) last.text += part.value
    else result.push({ text: part.value, unit })
  }
  return result.map((part) => ({ ...part, text: part.text.trim() })).filter((part) => part.text)
}

/** A stored format (`epub`) as the cards print it (`EPUB`). */
export function formatFileFormat(format: string | null | undefined): string {
  return (format ?? '').toUpperCase()
}

/** A count with its sign, for "+512 this year" and "+10" more volumes. */
export function formatSignedCount(value: number): string {
  return formatNumber(value, { signDisplay: 'always' })
}

/** A listening length on the library cards: minutes stay up to a hundred hours (22h 34m), then whole hours. */
export function formatListening(seconds: number | null | undefined): string {
  return formatSpan(seconds, { minutesBelowHours: 100 })
}
