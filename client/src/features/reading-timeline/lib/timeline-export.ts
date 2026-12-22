import type { ReadingTimelineBook, ReadingTimelineDay, ReadingTimelineOrder, ReadingTimelineSitting } from '@bookorbit/types'
import { READING_TIMELINE_DAYS_MAX } from '@bookorbit/types'
import { csvCell } from '@/features/reading-history/lib/history-export'
import { localDay } from '@/features/statistics/shared/lib/format'
import { fetchTimelineDay, fetchTimelineDays, type TimelineFilterParams } from '../api/reading-timeline.api'

export type TimelineExportFormat = 'csv' | 'json'

/** The most sessions one file holds. */
export const TIMELINE_EXPORT_MAX = 50_000

export interface TimelineExportRow {
  /** The day it began on, in the account's time zone. */
  day: string
  startedAt: string
  endedAt: string
  durationSeconds: number
  title: string | null
  authors: string[]
  library: string | null
  medium: string
  format: string | null
  device: string
  endProgress: number | null
  bookId: number
  sessionId: number
}

const CSV_COLUMNS: { name: string; value: (row: TimelineExportRow) => string | number | null }[] = [
  { name: 'day', value: (row) => row.day },
  { name: 'started_at', value: (row) => row.startedAt },
  { name: 'ended_at', value: (row) => row.endedAt },
  { name: 'duration_seconds', value: (row) => row.durationSeconds },
  { name: 'title', value: (row) => row.title },
  { name: 'authors', value: (row) => row.authors.join('; ') },
  { name: 'library', value: (row) => row.library },
  { name: 'medium', value: (row) => row.medium },
  { name: 'format', value: (row) => row.format },
  { name: 'device', value: (row) => row.device },
  { name: 'end_progress', value: (row) => row.endProgress },
  { name: 'book_id', value: (row) => row.bookId },
  { name: 'session_id', value: (row) => row.sessionId },
]

/** Machine-readable columns, so the header stays the same in every language. */
export function toCsv(rows: TimelineExportRow[]): string {
  const lines = rows.map((row) => CSV_COLUMNS.map((column) => csvCell(column.value(row))).join(','))
  return `${[CSV_COLUMNS.map((column) => column.name).join(','), ...lines].join('\n')}\n`
}

export function toJson(rows: TimelineExportRow[]): string {
  return `${JSON.stringify(rows, null, 2)}\n`
}

/**
 * Every session of the filtered days, once each: one that runs past midnight belongs to two days but
 * is one line. Days are fetched a page at a time, so the file never waits on the whole history at once.
 */
export async function collectTimelineRows(
  filters: TimelineFilterParams,
  options: { order: ReadingTimelineOrder; timeZone: string; onDays: (done: number) => void; signal: AbortSignal },
): Promise<{ rows: TimelineExportRow[]; complete: boolean }> {
  const { order, timeZone, onDays, signal } = options
  const rows: TimelineExportRow[] = []
  const seen = new Set<number>()

  /** False once the file is full. */
  function keep(day: ReadingTimelineDay, books: Map<number, ReadingTimelineBook>): boolean {
    const brief = day.brief?.sittings ?? []
    const byStart = (a: ReadingTimelineSitting, b: ReadingTimelineSitting) =>
      a.startedAt === b.startedAt ? 0 : a.startedAt < b.startedAt === (order === 'oldest') ? -1 : 1
    for (const sitting of [...day.sittings, ...brief].sort(byStart)) {
      const book = books.get(sitting.bookId)
      for (const session of order === 'oldest' ? sitting.sessions : [...sitting.sessions].reverse()) {
        if (seen.has(session.id)) continue
        if (rows.length >= TIMELINE_EXPORT_MAX) return false
        seen.add(session.id)
        rows.push({
          day: localDay(session.startedAt, timeZone),
          startedAt: session.startedAt,
          endedAt: session.endedAt,
          durationSeconds: session.durationSeconds,
          title: book?.title ?? null,
          authors: book?.authors ?? [],
          library: book?.libraryName ?? null,
          medium: sitting.medium,
          format: session.format,
          device: session.device,
          endProgress: session.endProgress,
          bookId: sitting.bookId,
          sessionId: session.id,
        })
      }
    }
    return true
  }

  let cursor: string | null = null
  let done = 0
  do {
    const page = await fetchTimelineDays(filters, { order, cursor, limit: READING_TIMELINE_DAYS_MAX }, signal)
    const books = new Map(page.books.map((book) => [book.id, book]))
    for (const day of page.days) {
      const full = day.more ? await fetchTimelineDay(filters, day.day, order, signal) : null
      if (full) for (const book of full.books) books.set(book.id, book)
      if (!keep(full?.day ?? day, books)) return { rows, complete: false }
      onDays(++done)
    }
    cursor = page.nextCursor
  } while (cursor !== null)
  return { rows, complete: true }
}
