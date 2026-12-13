import { SERIES_VOLUME_SLOT_LIMIT, type SeriesVolumeStatus } from '@bookorbit/types'

/** One bar of a status track. The title is what the bar says under the pointer. */
export type StatusSegment = { key?: string | number; status: SeriesVolumeStatus; title?: string }

export type StatusCounts = { read: number; reading: number; unread: number }

const STATUS_ORDER = ['read', 'reading', 'unread'] as const

/**
 * Bars for counts alone: one per issue while they fit in `limit`, and past that each status' share of
 * `limit`. A status with any issue keeps at least one bar, so a single unread issue among thousands
 * still shows and a bar is only all green when everything is read.
 */
export function segmentsFromCounts(counts: StatusCounts, limit: number = SERIES_VOLUME_SLOT_LIMIT): StatusSegment[] {
  const present = STATUS_ORDER.filter((status) => counts[status] > 0)
  const total = present.reduce((sum, status) => sum + counts[status], 0)
  if (total <= limit) return present.flatMap((status) => repeat(status, counts[status]))

  const bars = new Map(present.map((status) => [status, Math.max(1, Math.round((counts[status] / total) * limit))]))
  const widest = present.reduce((a, b) => (bars.get(b)! > bars.get(a)! ? b : a))
  const spare = limit - [...bars.values()].reduce((sum, count) => sum + count, 0)
  bars.set(widest, bars.get(widest)! + spare)
  return present.flatMap((status) => repeat(status, bars.get(status)!))
}

function repeat(status: SeriesVolumeStatus, count: number): StatusSegment[] {
  return Array.from({ length: count }, () => ({ status }))
}
