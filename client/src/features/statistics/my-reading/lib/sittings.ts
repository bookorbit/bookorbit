import type { ReadingDaySession, ReadingStatsDevice } from '@bookorbit/types'

/** Sessions of one book this close together (in minutes) read as one sitting; sync splits one sitting into many. */
export const SITTING_GAP_MINUTES = 10

export interface Sitting {
  startedAt: string
  seconds: number
  progress: number
  sessions: number
  devices: ReadingStatsDevice[]
  formats: string[]
  listened: boolean
}

export interface DayBook {
  bookId: number
  title: string | null
  hasCover: boolean
  coverVersion: string | null
  seconds: number
  progress: number
  sessions: number
  sittings: Sitting[]
}

/** The day's sessions by book, in the order the books were first opened, each split into sittings. */
export function groupDaySessions(sessions: ReadingDaySession[]): DayBook[] {
  const books = new Map<number, { first: ReadingDaySession; list: ReadingDaySession[] }>()
  for (const session of sessions) {
    const entry = books.get(session.bookId)
    if (entry) entry.list.push(session)
    else books.set(session.bookId, { first: session, list: [session] })
  }
  return [...books.values()].map(({ first, list }) => {
    const sittings: Array<Sitting & { end: number }> = []
    for (const session of list) {
      // Real instants, not local clock minutes: a session that crosses midnight would otherwise end "before" the next one starts.
      const start = Date.parse(session.startedAt)
      const end = Math.max(start, Date.parse(session.endedAt))
      const gain = session.progressDelta && session.progressDelta > 0 ? session.progressDelta : 0
      const last = sittings.at(-1)
      if (last && start - last.end <= SITTING_GAP_MINUTES * 60_000) {
        last.end = Math.max(last.end, end)
        last.seconds += session.secondsOnDay
        last.progress += gain
        last.sessions += 1
        if (!last.devices.includes(session.device)) last.devices.push(session.device)
        if (session.format && !last.formats.includes(session.format.toUpperCase())) last.formats.push(session.format.toUpperCase())
        if (session.medium === 'listening') last.listened = true
      } else {
        sittings.push({
          startedAt: session.startedAt,
          end,
          seconds: session.secondsOnDay,
          progress: gain,
          sessions: 1,
          devices: [session.device],
          formats: session.format ? [session.format.toUpperCase()] : [],
          listened: session.medium === 'listening',
        })
      }
    }
    return {
      bookId: first.bookId,
      title: first.bookTitle,
      hasCover: first.hasCover,
      coverVersion: first.coverVersion,
      seconds: list.reduce((sum, s) => sum + s.secondsOnDay, 0),
      progress: list.reduce((sum, s) => sum + (s.progressDelta && s.progressDelta > 0 ? s.progressDelta : 0), 0),
      sessions: list.length,
      sittings: sittings.map(({ end: _end, ...sitting }) => sitting),
    }
  })
}
