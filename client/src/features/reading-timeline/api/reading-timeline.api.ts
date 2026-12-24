import type {
  ActivityMediaBucket,
  ReadingStatsDevice,
  ReadingTimelineCalendar,
  ReadingTimelineDayResponse,
  ReadingTimelineDaysPage,
  ReadingTimelineOrder,
} from '@bookorbit/types'
import { api } from '@/lib/api'

export interface TimelineFilterParams {
  libraryId: number | null
  search: string
  bookId: number | null
  medium: ActivityMediaBucket | null
  device: ReadingStatsDevice | null
}

function filterParams(filters: TimelineFilterParams): URLSearchParams {
  const search = new URLSearchParams()
  if (filters.libraryId !== null) search.set('libraryId', String(filters.libraryId))
  if (filters.search.trim()) search.set('search', filters.search.trim())
  if (filters.bookId !== null) search.set('bookId', String(filters.bookId))
  if (filters.medium) search.set('medium', filters.medium)
  if (filters.device) search.set('device', filters.device)
  return search
}

async function readJson<T>(path: string, query: URLSearchParams, signal?: AbortSignal): Promise<T> {
  const text = query.toString()
  const res = await api(`/api/v1/reading-timeline/${path}${text ? `?${text}` : ''}`, { signal })
  if (!res.ok) throw new Error(`Timeline request failed: ${res.status}`)
  return res.json() as Promise<T>
}

export function fetchTimelineCalendar(filters: TimelineFilterParams, signal?: AbortSignal): Promise<ReadingTimelineCalendar> {
  return readJson('calendar', filterParams(filters), signal)
}

export function fetchTimelineDays(
  filters: TimelineFilterParams,
  page: { order: ReadingTimelineOrder; cursor: string | null; limit: number },
  signal?: AbortSignal,
): Promise<ReadingTimelineDaysPage> {
  const query = filterParams(filters)
  query.set('order', page.order)
  query.set('limit', String(page.limit))
  if (page.cursor) query.set('cursor', page.cursor)
  return readJson('days', query, signal)
}

export function fetchTimelineDay(
  filters: TimelineFilterParams,
  day: string,
  order: ReadingTimelineOrder,
  signal?: AbortSignal,
): Promise<ReadingTimelineDayResponse> {
  const query = filterParams(filters)
  query.set('order', order)
  return readJson(`days/${day}`, query, signal)
}
