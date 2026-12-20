import type { AudiobookManifestAsset, AudiobookManifestChapter, BookReadingSession } from '@bookorbit/types'

/** A chapter on the book's own clock, in seconds. */
export interface TimelineChapter {
  index: number
  id: string
  title: string
  start: number
  end: number
}

/** Where each asset starts on the book's clock, in seconds. An asset with no known length counts as 0. */
export function assetOffsets(assets: Pick<AudiobookManifestAsset, 'durationMs'>[]): number[] {
  const offsets: number[] = []
  let total = 0
  for (const asset of assets) {
    offsets.push(total)
    total += (asset.durationMs ?? 0) / 1000
  }
  return offsets
}

/** The asset holding a point on the book's clock, and how far into that asset the point is. */
export function locate(assets: Pick<AudiobookManifestAsset, 'durationMs'>[], seconds: number): { index: number; offset: number } {
  if (assets.length === 0) return { index: 0, offset: 0 }
  const target = Math.max(0, seconds)
  let start = 0
  for (let i = 0; i < assets.length; i++) {
    const length = (assets[i]!.durationMs ?? 0) / 1000
    if (i === assets.length - 1 || start + length > target) {
      return { index: i, offset: Math.max(0, Math.min(target - start, length || target - start)) }
    }
    start += length
  }
  return { index: assets.length - 1, offset: 0 }
}

export function toTimelineChapters(chapters: AudiobookManifestChapter[], totalSeconds: number): TimelineChapter[] {
  return chapters.map((chapter, index) => ({
    index,
    id: chapter.id,
    title: chapter.title,
    start: chapter.startMs / 1000,
    end: Math.min(totalSeconds || Infinity, chapter.endMs / 1000),
  }))
}

/** The chapter playing at a point, or -1 before the first chapter or with no chapters. */
export function chapterIndexAt(chapters: TimelineChapter[], seconds: number): number {
  let current = -1
  for (const chapter of chapters) {
    if (chapter.start <= seconds + 0.001) current = chapter.index
    else break
  }
  return current
}

/** The span the chapter bar covers: the chapter playing, or the whole book without chapters. */
export function chapterSpan(chapters: TimelineChapter[], index: number, totalSeconds: number): { start: number; end: number } {
  const chapter = index >= 0 ? chapters[index] : undefined
  if (!chapter) return { start: 0, end: totalSeconds }
  const next = chapters[index + 1]
  const end = next ? next.start : Math.max(chapter.end, totalSeconds)
  return { start: chapter.start, end: Math.max(chapter.start, end) }
}

/** A rewind that stays inside the chapter it starts in (a stop just after a chapter began resumes at its start). */
export function rewindWithinChapter(seconds: number, position: number, chapters: TimelineChapter[]): number {
  if (seconds <= 0) return 0
  const index = chapterIndexAt(chapters, position)
  if (index < 0) return seconds
  return Math.min(seconds, Math.max(0, position - chapters[index]!.start))
}

/** `1:04:15` or `4:15`. Digits stay ASCII: a clock reads the same in every language the app ships. */
export function formatClock(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`
}

/** Splits a length into whole hours and minutes for an "Xh Ym" message. */
export function hoursAndMinutes(seconds: number): { hours: number; minutes: number } {
  const total = Math.max(0, Math.round(seconds / 60))
  return { hours: Math.floor(total / 60), minutes: total % 60 }
}

const DAY_MS = 86_400_000
const FORECAST_WINDOW_DAYS = 14
const FORECAST_MIN_SECONDS = 20 * 60
const FORECAST_MIN_DAYS = 2
const FORECAST_MAX_DAYS = 365

/**
 * When the book would be finished at the listener's recent pace, as the iOS app works it out: the
 * book's listening over the last 14 days, spread over the days since the first of those sessions.
 * Needs two days and 20 minutes of listening; says nothing past a year.
 */
export function finishForecast(
  sessions: Pick<BookReadingSession, 'startedAt' | 'durationSeconds'>[],
  leftWallSeconds: number,
  now: Date = new Date(),
  pendingSeconds = 0,
): Date | null {
  if (!(leftWallSeconds > 0)) return null
  const windowStart = now.getTime() - FORECAST_WINDOW_DAYS * DAY_MS
  let listened = Math.max(0, pendingSeconds)
  let first = Infinity
  for (const session of sessions) {
    const started = Date.parse(session.startedAt)
    if (!Number.isFinite(started) || started < windowStart) continue
    listened += Math.max(0, session.durationSeconds)
    first = Math.min(first, started)
  }
  if (!Number.isFinite(first) || listened < FORECAST_MIN_SECONDS) return null
  const days = (now.getTime() - first) / DAY_MS
  if (days < FORECAST_MIN_DAYS - 1) return null
  const perDay = listened / Math.max(FORECAST_MIN_DAYS, Math.ceil(days))
  const daysNeeded = leftWallSeconds / perDay
  if (daysNeeded > FORECAST_MAX_DAYS) return null
  return new Date(now.getTime() + daysNeeded * DAY_MS)
}
