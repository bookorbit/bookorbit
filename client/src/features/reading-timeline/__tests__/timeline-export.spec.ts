import { beforeEach, describe, expect, it, vi } from 'vitest'
import { READING_TIMELINE_DAYS_MAX, type ReadingTimelineDay, type ReadingTimelineOrder } from '@bookorbit/types'
import { collectTimelineRows, TIMELINE_EXPORT_MAX, toCsv, toJson, type TimelineExportRow } from '../lib/timeline-export'
import { book, dayOf, session, sitting } from './fixtures'

interface Request {
  route: string
  query: Record<string, string>
  signal: AbortSignal | undefined
}

/** The pages of the list in the order they are asked for, and the whole days by name. */
const server = {
  pages: [] as ReadingTimelineDay[][],
  full: new Map<string, ReadingTimelineDay | null>(),
  requests: [] as Request[],
  failing: false,
}

const BOOKS = [
  book(10, 'Dune', { authors: ['Frank Herbert'], libraryName: 'Novels' }),
  book(11, 'Good Omens', { authors: ['Terry Pratchett', 'Neil Gaiman'] }),
]

vi.mock('@/lib/api', () => ({
  api: async (url: string, init: { signal?: AbortSignal }) => {
    const { pathname, searchParams } = new URL(url, 'http://localhost')
    const query = Object.fromEntries(searchParams)
    const route = pathname.replace('/api/v1/reading-timeline/', '')
    server.requests.push({ route, query, signal: init.signal })
    init.signal?.throwIfAborted()
    if (server.failing) return new Response(null, { status: 500 })
    if (route !== 'days') {
      return Response.json({ timezone: 'UTC', day: server.full.get(route.slice('days/'.length)) ?? null, books: [book(12, 'Emma')] })
    }
    const page = Number(query.cursor?.replace('page-', '') ?? 0)
    const nextCursor = page + 1 < server.pages.length ? `page-${page + 1}` : null
    return Response.json({ timezone: 'UTC', days: server.pages[page] ?? [], books: BOOKS, nextCursor })
  },
}))

const NONE = { libraryId: null, search: '', bookId: null, medium: null, device: null }

function collect(order: ReadingTimelineOrder = 'newest', options: { timeZone?: string; signal?: AbortSignal; filters?: Partial<typeof NONE> } = {}) {
  const onDays = vi.fn<(done: number) => void>()
  const result = collectTimelineRows(
    { ...NONE, ...options.filters },
    { order, timeZone: options.timeZone ?? 'UTC', onDays, signal: options.signal ?? new AbortController().signal },
  )
  return { result, progress: () => onDays.mock.calls.map(([done]) => done) }
}

const ids = async (order: ReadingTimelineOrder, timeZone?: string) => (await collect(order, { timeZone }).result).rows.map((row) => row.sessionId)

/** A sitting of the sessions given as id, start and end, on 20 December unless the time says otherwise. */
function sat(...parts: [id: number, startedAt: string, endedAt: string][]) {
  const at = (time: string) => (time.includes('T') ? `${time}:00.000Z` : `2026-12-20T${time}:00.000Z`)
  const sessions = parts.map(([id, startedAt, endedAt]) => session({ id, startedAt: at(startedAt), endedAt: at(endedAt) }))
  return sitting({ key: String(parts[0]![0]), startedAt: sessions[0]!.startedAt, endedAt: sessions.at(-1)!.endedAt, sessions })
}

beforeEach(() => {
  server.pages = []
  server.full = new Map()
  server.requests = []
  server.failing = false
})

describe('collectTimelineRows', () => {
  it('has a row per session with what was recorded and the book it was spent on', async () => {
    const listened = session({
      id: 2,
      startedAt: '2026-12-20T09:00:00.000Z',
      endedAt: '2026-12-20T09:20:00.000Z',
      durationSeconds: 1100,
      endProgress: null,
      device: 'ios',
      format: null,
      sessionType: 'listen',
    })
    const both = [sitting(), sitting({ key: '2', bookId: 11, medium: 'listening', startedAt: listened.startedAt, sessions: [listened] })]
    server.pages = [[dayOf('2026-12-20', { sittings: both })]]

    expect(await collect('oldest').result).toEqual({
      complete: true,
      rows: [
        {
          day: '2026-12-20',
          startedAt: '2026-12-20T07:42:00.000Z',
          endedAt: '2026-12-20T08:30:00.000Z',
          durationSeconds: 2880,
          title: 'Dune',
          authors: ['Frank Herbert'],
          library: 'Novels',
          medium: 'reading',
          format: 'epub',
          device: 'kobo',
          endProgress: 48,
          bookId: 10,
          sessionId: 1,
        },
        {
          day: '2026-12-20',
          startedAt: '2026-12-20T09:00:00.000Z',
          endedAt: '2026-12-20T09:20:00.000Z',
          durationSeconds: 1100,
          title: 'Good Omens',
          authors: ['Terry Pratchett', 'Neil Gaiman'],
          library: 'Novels',
          medium: 'listening',
          format: null,
          device: 'ios',
          endProgress: null,
          bookId: 11,
          sessionId: 2,
        },
      ],
    })
  })

  it('asks for the filtered days a page at a time until there are no more', async () => {
    server.pages = [[dayOf('2026-12-20', { sittings: [sitting()] })], [dayOf('2026-12-18')], [dayOf('2026-12-11')]]
    const filters = { libraryId: 3, search: 'dune', bookId: 10, medium: 'reading', device: 'kobo' } as unknown as Partial<typeof NONE>
    const { result, progress } = collect('newest', { filters })
    await result

    const query = { libraryId: '3', search: 'dune', bookId: '10', medium: 'reading', device: 'kobo', order: 'newest', limit: '31' }
    expect(READING_TIMELINE_DAYS_MAX).toBe(31)
    expect(server.requests.map(({ route, query: asked }) => [route, asked])).toEqual([
      ['days', query],
      ['days', { ...query, cursor: 'page-1' }],
      ['days', { ...query, cursor: 'page-2' }],
    ])
    expect(progress()).toEqual([1, 2, 3])
  })

  it('has nothing for days without a session', async () => {
    server.pages = [[]]
    expect(await collect().result).toEqual({ rows: [], complete: true })
  })

  it('runs in the order of the list, within a day and within a sitting', async () => {
    const early = sat([1, '07:00', '07:20'], [2, '07:25', '07:40'])
    const late = sat([3, '21:00', '21:20'], [4, '21:25', '21:40'])
    const before = sat([5, '2026-12-19T10:00', '2026-12-19T10:20'])

    server.pages = [[dayOf('2026-12-20', { sittings: [late, early] }), dayOf('2026-12-19', { sittings: [before] })]]
    expect(await ids('newest')).toEqual([4, 3, 2, 1, 5])

    server.pages = [[dayOf('2026-12-19', { sittings: [before] }), dayOf('2026-12-20', { sittings: [early, late] })]]
    expect(await ids('oldest')).toEqual([5, 1, 2, 3, 4])
  })

  it('puts the brief sittings among the others by their time', async () => {
    const day = (first: ReturnType<typeof sat>, last: ReturnType<typeof sat>) =>
      dayOf('2026-12-20', { sittings: [first, last], brief: { books: 1, seconds: 20, sittings: [sat([9, '12:00', '12:00'])] } })
    const morning = sat([1, '07:00', '07:20'])
    const evening = sat([3, '21:00', '21:20'])

    server.pages = [[day(evening, morning)]]
    expect(await ids('newest')).toEqual([3, 9, 1])
    server.pages = [[day(morning, evening)]]
    expect(await ids('oldest')).toEqual([1, 9, 3])
  })

  it('has a session across midnight once, on the day it began, whichever day comes first', async () => {
    const night = { id: 2, startedAt: '2026-12-19T23:50:00.000Z', endedAt: '2026-12-20T00:20:00.000Z' }
    const friday = dayOf('2026-12-19', {
      sittings: [sitting({ startedAt: night.startedAt, endedAt: '2026-12-20T00:00:00.000Z', crossesMidnight: true, sessions: [session(night)] })],
    })
    const saturday = dayOf('2026-12-20', {
      sittings: [
        sitting({ startedAt: '2026-12-20T00:00:00.000Z', endedAt: night.endedAt, crossesMidnight: true, sessions: [session(night)] }),
        sat([3, '09:00', '09:30']),
      ],
    })

    server.pages = [[friday], [saturday]]
    const forwards = await collect('oldest').result
    expect(forwards.rows.map(({ sessionId, day }) => [sessionId, day])).toEqual([
      [2, '2026-12-19'],
      [3, '2026-12-20'],
    ])

    server.pages = [[saturday], [friday]]
    const backwards = await collect('newest').result
    expect(backwards.rows.map(({ sessionId, day }) => [sessionId, day])).toEqual([
      [3, '2026-12-20'],
      [2, '2026-12-19'],
    ])
  })

  it("names the day in the account's zone", async () => {
    server.pages = [[dayOf('2026-12-19', { sittings: [sat([1, '2026-12-20T03:10', '2026-12-20T03:40'])] })]]
    const { rows } = await collect('newest', { timeZone: 'America/New_York' }).result
    expect(rows[0]).toMatchObject({ day: '2026-12-19', startedAt: '2026-12-20T03:10:00.000Z' })
  })

  it('fetches the sittings a busy day holds back, and the books only they need', async () => {
    const held = sitting({ key: '2', bookId: 12, startedAt: '2026-12-20T06:00:00.000Z', sessions: [session({ id: 2 })] })
    const more = { sittings: 3, seconds: 600, ended: 0, bookIds: [12] }
    server.pages = [[dayOf('2026-12-20', { sittings: [sitting()], more }), dayOf('2026-12-19')]]
    server.full.set('2026-12-20', dayOf('2026-12-20', { sittings: [sitting(), held] }))

    const { result, progress } = collect('newest', { filters: { libraryId: 3 } as unknown as Partial<typeof NONE> })
    expect((await result).rows.map((row) => row.title)).toEqual(['Dune', 'Emma'])
    expect(server.requests.map(({ route, query }) => [route, query.libraryId, query.order])).toEqual([
      ['days', '3', 'newest'],
      ['days/2026-12-20', '3', 'newest'],
    ])
    expect(progress()).toEqual([1, 2])
  })

  it('makes do with what it has when a busy day is gone by the time it is asked for', async () => {
    const more = { sittings: 3, seconds: 600, ended: 0, bookIds: [10] }
    server.pages = [[dayOf('2026-12-20', { sittings: [sitting()], more })]]
    expect(await ids('newest')).toEqual([1])
  })

  it('has no title for a book the server did not name', async () => {
    server.pages = [[dayOf('2026-12-20', { sittings: [sitting({ bookId: 99 })] })]]
    expect((await collect().result).rows[0]).toMatchObject({ title: null, authors: [], library: null, bookId: 99 })
  })

  it('fails as a whole when a page fails', async () => {
    server.failing = true
    await expect(collect().result).rejects.toThrow('500')
  })

  it('stops when the page is left', async () => {
    server.pages = [[dayOf('2026-12-20', { sittings: [sitting()] })], [dayOf('2026-12-19')]]
    const controller = new AbortController()
    const { result } = collect('newest', { signal: controller.signal })
    controller.abort()
    await expect(result).rejects.toThrow('aborted')
    expect(server.requests).toHaveLength(2)
    expect(server.requests.every(({ signal }) => signal === controller.signal)).toBe(true)
  })

  describe('at the limit', () => {
    const many = (count: number, from = 1) => sitting({ sessions: Array.from({ length: count }, (_, index) => session({ id: from + index })) })

    it('is complete with exactly as many sessions as fit, also when days without one follow', async () => {
      const last = dayOf('2026-12-19', { sittings: [many(1, TIMELINE_EXPORT_MAX)] })
      server.pages = [[dayOf('2026-12-20', { sittings: [many(TIMELINE_EXPORT_MAX)] }), last], [dayOf('2026-12-18')]]
      const { rows, complete } = await collect().result
      expect(TIMELINE_EXPORT_MAX).toBe(50_000)
      expect(rows).toHaveLength(50_000)
      expect(complete).toBe(true)
    })

    it('keeps the first ones, says it is not complete, and asks for no more', async () => {
      server.pages = [[dayOf('2026-12-20', { sittings: [many(TIMELINE_EXPORT_MAX + 1)] })], [dayOf('2026-12-18')]]
      const { rows, complete } = await collect('oldest').result
      expect(rows).toHaveLength(50_000)
      expect(rows.at(-1)!.sessionId).toBe(50_000)
      expect(complete).toBe(false)
      expect(server.requests).toHaveLength(1)
    })
  })
})

describe('the exported file', () => {
  const ROW: TimelineExportRow = {
    day: '2026-12-20',
    startedAt: '2026-12-20T07:42:00.000Z',
    endedAt: '2026-12-20T08:30:00.000Z',
    durationSeconds: 2880,
    title: 'Good Omens',
    authors: ['Terry Pratchett', 'Neil Gaiman'],
    library: 'Novels',
    medium: 'reading',
    format: 'epub',
    device: 'kobo',
    endProgress: 48.34,
    bookId: 11,
    sessionId: 1,
  }

  it('is a CSV with a header and a line per session', () => {
    expect(toCsv([ROW]).split('\n')).toEqual([
      'day,started_at,ended_at,duration_seconds,title,authors,library,medium,format,device,end_progress,book_id,session_id',
      '2026-12-20,2026-12-20T07:42:00.000Z,2026-12-20T08:30:00.000Z,2880,Good Omens,Terry Pratchett; Neil Gaiman,Novels,reading,epub,kobo,48.34,11,1',
      '',
    ])
  })

  it('keeps a title with commas, quotes and line breaks in its column', () => {
    const line = toCsv([{ ...ROW, title: 'Yes, "Chef"\nTwo' }])
    expect(line).toContain(',2880,"Yes, ""Chef""\nTwo",Terry Pratchett')
  })

  it('leaves unknown values empty but writes a zero', () => {
    const line = toCsv([{ ...ROW, title: null, authors: [], library: null, format: null, endProgress: null }]).split('\n')[1]
    expect(line).toBe('2026-12-20,2026-12-20T07:42:00.000Z,2026-12-20T08:30:00.000Z,2880,,,,reading,,kobo,,11,1')
    expect(toCsv([{ ...ROW, endProgress: 0 }]).split('\n')[1]).toContain(',kobo,0,11,1')
  })

  it('has only the header without sessions', () => {
    expect(toCsv([]).trim().split('\n')).toHaveLength(1)
  })

  it('is JSON that reads back as the same rows', () => {
    expect(JSON.parse(toJson([ROW]))).toEqual([ROW])
    expect(JSON.parse(toJson([]))).toEqual([])
  })
})
