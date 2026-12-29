import { beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref } from 'vue'
import type { ReadingTimelineDay } from '@bookorbit/types'
import { addDays } from '@/features/statistics/shared/lib/format'
import { book, calendarOf, dayOf } from './fixtures'

interface Request {
  route: string
  query: Record<string, string>
  signal: AbortSignal | undefined
}

/** Stands in for the server: days in either order, paged by the last day of the page before. */
const server = {
  days: [] as string[],
  /** Days that take a place on a page but have nothing to show, so the calendar leaves them out. */
  blank: [] as string[],
  /** Seconds of every day, to tell an answer from an older one. */
  seconds: 600,
  /** What becomes of each request: answered at once, held until the test answers it, or refused. */
  rule: (() => 'answer') as (request: Request) => 'answer' | 'hold' | 'fail',
  requests: [] as Request[],
  held: [] as { request: Request; answer: () => void; fail: () => void }[],
}

function bodyOf({ route, query }: Request, seconds: number) {
  const shown = server.days.filter((key) => !server.blank.includes(key))
  if (route === 'calendar') return calendarOf(shown, '2026-12-20')
  const day = (key: string): ReadingTimelineDay => dayOf(key, { seconds, readingSeconds: seconds })
  if (route !== 'days') {
    const key = route.slice('days/'.length)
    return { timezone: 'UTC', day: server.days.includes(key) ? day(key) : null, books: [book(99, 'Only on the whole day')] }
  }
  const newest = query.order === 'newest'
  const ordered = newest ? [...server.days].reverse() : server.days
  const { cursor } = query
  const after = cursor ? ordered.filter((key) => (newest ? key < cursor : key > cursor)) : ordered
  const page = after.slice(0, Number(query.limit))
  const listed = page.filter((key) => shown.includes(key))
  const books = listed.map((key) => book(Number(key.replaceAll('-', '')), `Read on ${key}`))
  return { timezone: 'UTC', days: listed.map(day), books, nextCursor: after.length > page.length ? page.at(-1) : null }
}

vi.mock('@/lib/api', () => ({
  api: (url: string, init: { signal?: AbortSignal }) => {
    const { pathname, searchParams } = new URL(url, 'http://localhost')
    const request = { route: pathname.replace('/api/v1/reading-timeline/', ''), query: Object.fromEntries(searchParams), signal: init.signal }
    server.requests.push(request)
    const { seconds } = server
    const answer = () => Response.json(bodyOf(request, seconds))
    const verdict = server.rule(request)
    if (verdict === 'fail') return Promise.resolve(new Response(null, { status: 500 }))
    if (verdict === 'answer') return Promise.resolve(answer())
    return new Promise<Response>((resolve, reject) => {
      server.held.push({ request, answer: () => resolve(answer()), fail: () => reject(new TypeError('Failed to fetch')) })
    })
  },
}))

const { useTimeline } = await import('../composables/useTimeline')
type TimelineRequest = import('../composables/useTimeline').TimelineRequest

const ALL: TimelineRequest = { libraryId: null, search: '', bookId: null, medium: null, device: null, order: 'newest' }

/** Forty days in a row: 11 November to 20 December. Newest first, pages of 14 end on 7 December and 23 November. */
const FORTY = Array.from({ length: 40 }, (_, index) => addDays('2026-11-11', index))

async function flush() {
  for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setTimeout(resolve, 0))
}

function open(initial: Partial<TimelineRequest> = {}) {
  const request = ref<TimelineRequest>({ ...ALL, ...initial })
  const scope = effectScope()
  const timeline = scope.run(() => useTimeline(request))!
  return { request, timeline, stop: () => scope.stop() }
}

/** Opens the list and waits for its first page, then forgets the requests that took. */
async function opened(initial: Partial<TimelineRequest> = {}) {
  const page = open(initial)
  await flush()
  server.requests = []
  return page
}

const asked = () => server.requests.map(({ route, query }) => (route === 'days' ? `days after ${query.cursor ?? 'none'}` : route))
const loadedDays = ({ days }: ReturnType<typeof useTimeline>) => [...days.value.keys()].sort()

beforeEach(() => {
  server.days = FORTY
  server.blank = []
  server.seconds = 600
  server.rule = () => 'answer'
  server.requests = []
  server.held = []
})

describe('useTimeline first load', () => {
  it('asks for the calendar and the first page side by side, and lays out every day once both are there', async () => {
    server.rule = () => 'hold'
    const { timeline } = open()

    expect(server.requests.map(({ route, query }) => [route, query])).toEqual([
      ['calendar', {}],
      ['days', { order: 'newest', limit: '14' }],
    ])
    expect(timeline.loading.value).toBe(true)
    expect(timeline.rows.value).toEqual([])

    server.held[1]!.answer()
    await flush()
    expect(timeline.loading.value).toBe(true)

    server.held[0]!.answer()
    await flush()
    expect(timeline.loading.value).toBe(false)
    expect(timeline.error.value).toBe(false)
    expect(timeline.rows.value.map((row) => row.key).slice(0, 3)).toEqual(['month-2026-12', '2026-12-20', '2026-12-19'])
    expect(timeline.rows.value.filter((row) => row.kind === 'day')).toHaveLength(40)
    expect(loadedDays(timeline)).toEqual(FORTY.slice(26))
    expect(timeline.books.value.get(20261220)?.title).toBe('Read on 2026-12-20')
  })

  it('sends the filters by the names the server knows, and the order only where days are listed', async () => {
    open({ libraryId: 3, search: ' night owl ', bookId: 40, medium: 'listening', device: 'unknown', order: 'oldest' })
    const filters = { libraryId: '3', search: 'night owl', bookId: '40', medium: 'listening', device: 'unknown' }
    expect(server.requests.map(({ query }) => query)).toEqual([filters, { ...filters, order: 'oldest', limit: '14' }])
  })

  it.each(['calendar', 'days'])('reports an error when the %s request fails, and recovers on the next try', async (route) => {
    server.rule = (request) => (request.route === route ? 'fail' : 'answer')
    const { timeline } = open()
    await flush()
    expect(timeline.error.value).toBe(true)
    expect(timeline.loading.value).toBe(false)
    expect(timeline.rows.value).toEqual([])

    server.rule = () => 'answer'
    await timeline.refresh()
    expect(timeline.error.value).toBe(false)
    expect(loadedDays(timeline)).toEqual(FORTY.slice(26))
  })

  it('has no rows and asks for no more when nothing was recorded', async () => {
    server.days = []
    const { timeline } = await opened()
    timeline.ensureRange(0, 10)
    expect(timeline.calendar.value).not.toBeNull()
    expect(timeline.rows.value).toEqual([])
    expect(asked()).toEqual([])
  })
})

describe('useTimeline paging', () => {
  it('loads the pages in view once each, from the last day of the page before', async () => {
    const { timeline } = await opened()

    timeline.ensureRange(0, 13)
    expect(asked()).toEqual([])

    timeline.ensureRange(10, 20)
    timeline.ensureRange(12, 27)
    expect(asked()).toEqual(['days after 2026-12-07'])
    await flush()
    expect(loadedDays(timeline)).toEqual(FORTY.slice(12))

    timeline.ensureRange(20, 30)
    expect(asked()).toEqual(['days after 2026-12-07', 'days after 2026-11-23'])
    await flush()
    expect(loadedDays(timeline)).toEqual(FORTY)

    timeline.ensureRange(0, 39)
    expect(server.requests).toHaveLength(2)
  })

  it('loads only the page a jump lands on, and nothing past the last day', async () => {
    const { timeline } = await opened()
    timeline.ensureRange(35, 90)
    await flush()
    expect(asked()).toEqual(['days after 2026-11-23'])
    expect(loadedDays(timeline)).toEqual([...FORTY.slice(0, 12), ...FORTY.slice(26)])
  })

  it('pages from the first day on when the oldest come first', async () => {
    const { timeline } = await opened({ order: 'oldest' })
    expect(loadedDays(timeline)).toEqual(FORTY.slice(0, 14))
    timeline.ensureRange(14, 20)
    await flush()
    expect(server.requests.map(({ query }) => query)).toEqual([{ order: 'oldest', limit: '14', cursor: '2026-11-24' }])
    expect(loadedDays(timeline)).toEqual(FORTY.slice(0, 28))
  })

  it('marks only the days of a page that failed, and waits for the reader to try again', async () => {
    const { timeline } = await opened()
    server.rule = () => 'fail'
    timeline.ensureRange(10, 20)
    await flush()
    expect([13, 14, 27, 28].map(timeline.dayFailed)).toEqual([false, true, true, false])

    timeline.ensureRange(12, 22)
    await flush()
    expect(server.requests).toHaveLength(1)

    await timeline.refresh()
    await flush()
    expect(asked().filter((route) => route === 'days after 2026-12-07')).toHaveLength(2)
    expect(timeline.dayFailed(20)).toBe(true)

    server.rule = () => 'answer'
    await timeline.refresh()
    expect(timeline.dayFailed(20)).toBe(false)
    await flush()
    expect(timeline.dayFailed(20)).toBe(false)
    expect(loadedDays(timeline)).toEqual(FORTY.slice(12))
  })

  it.each(['newest', 'oldest'] as const)('reads on when an answer holds fewer days than the page has, %s first', async (order) => {
    server.blank = ['2026-11-13', '2026-11-20', '2026-12-05', '2026-12-18']
    const { timeline } = await opened({ order })
    timeline.ensureRange(0, 35)
    await flush()
    expect(loadedDays(timeline)).toEqual(FORTY.filter((day) => !server.blank.includes(day)))
    expect([0, 13, 14, 35].map(timeline.dayFailed)).toEqual([false, false, false, false])
  })

  it('says a day failed when it is gone since the calendar was read, and drops it on the next try', async () => {
    const { timeline } = await opened()
    server.days = FORTY.filter((day) => day !== '2026-12-01')
    timeline.ensureRange(14, 20)
    await flush()
    expect(timeline.dayFailed(19)).toBe(true)

    await timeline.refresh()
    await flush()
    expect(timeline.dayFailed(19)).toBe(false)
    expect(timeline.rows.value.map((row) => row.key)).not.toContain('2026-12-01')
  })
})

describe('useTimeline filter changes', () => {
  it('keeps the old list on screen until the new one is complete', async () => {
    const { request, timeline } = await opened()
    server.days = ['2026-12-02']
    server.rule = () => 'hold'

    request.value = { ...ALL, libraryId: 3 }
    await nextTick()
    expect(timeline.loading.value).toBe(true)
    server.held[0]!.answer()
    await flush()
    expect(timeline.rows.value.filter((row) => row.kind === 'day')).toHaveLength(40)
    expect(loadedDays(timeline)).toEqual(FORTY.slice(26))

    server.held[1]!.answer()
    await flush()
    expect(timeline.loading.value).toBe(false)
    expect(timeline.rows.value.map((row) => row.key)).toContain('2026-12-02')
    expect(loadedDays(timeline)).toEqual(['2026-12-02'])
    expect([...timeline.books.value.keys()]).toEqual([20261202])
  })

  it('ignores a page of the old list that lands after the change, and cancels it', async () => {
    const { request, timeline } = await opened()
    server.rule = () => 'hold'
    timeline.ensureRange(14, 20)
    const old = server.held[0]!

    server.rule = () => 'answer'
    server.days = ['2026-12-02']
    request.value = { ...ALL, libraryId: 3 }
    await flush()
    expect(old.request.signal?.aborted).toBe(true)

    server.days = FORTY
    old.answer()
    await flush()
    expect(loadedDays(timeline)).toEqual(['2026-12-02'])
  })

  it('does not mark a day of the new list for a page of the old one that failed late', async () => {
    const { request, timeline } = await opened()
    server.rule = () => 'hold'
    timeline.ensureRange(14, 20)
    server.rule = () => 'answer'
    request.value = { ...ALL, libraryId: 3 }
    await flush()
    server.held[0]!.fail()
    await flush()
    expect(timeline.dayFailed(14)).toBe(false)
  })

  it('shows the last of two quick changes, even when the first is answered last', async () => {
    const { request, timeline } = await opened()
    server.rule = () => 'hold'
    request.value = { ...ALL, libraryId: 3 }
    await nextTick()
    request.value = { ...ALL, libraryId: 4 }
    await nextTick()
    const [first, second] = [server.held.slice(0, 2), server.held.slice(2)]
    expect(first.every(({ request: { signal } }) => signal?.aborted)).toBe(true)

    server.days = ['2026-12-04']
    second.forEach(({ answer }) => answer())
    await flush()
    server.days = ['2026-12-03']
    first.forEach(({ answer }) => answer())
    await flush()

    expect(loadedDays(timeline)).toEqual(['2026-12-04'])
    expect(timeline.loading.value).toBe(false)
  })

  it('asks nothing when the filters are rebuilt with the same values', async () => {
    const { request } = await opened()
    request.value = { ...ALL }
    await flush()
    expect(asked()).toEqual([])
  })

  it('replaces the old list by an error when the new one cannot be loaded, and clears it on the next change', async () => {
    const { request, timeline } = await opened()
    server.rule = () => 'fail'
    request.value = { ...ALL, libraryId: 3 }
    await flush()
    expect(timeline.error.value).toBe(true)
    expect(timeline.rows.value).toEqual([])

    server.rule = () => 'answer'
    request.value = ALL
    await flush()
    expect(timeline.error.value).toBe(false)
    expect(timeline.rows.value.filter((row) => row.kind === 'day')).toHaveLength(40)
  })

  it('cancels what is in flight when the page closes', () => {
    server.rule = () => 'hold'
    const { stop } = open()
    stop()
    expect(server.requests.map(({ signal }) => signal?.aborted)).toEqual([true, true])
  })
})

describe('useTimeline whole days', () => {
  it('loads every sitting of one day, says so while it does, and adds its books', async () => {
    const { timeline } = await opened({ medium: 'reading' })
    const loading = timeline.loadFullDay('2026-12-18')
    expect(server.requests.map(({ route, query }) => [route, query])).toEqual([['days/2026-12-18', { medium: 'reading', order: 'newest' }]])
    expect([...timeline.busyDays.value]).toEqual(['2026-12-18'])

    expect(await loading).toBe('shown')
    expect(timeline.busyDays.value.size).toBe(0)
    expect(timeline.fullDays.value.get('2026-12-18')?.day).toBe('2026-12-18')
    expect(timeline.books.value.get(99)?.title).toBe('Only on the whole day')
    expect(timeline.books.value.get(20261220)?.title).toBe('Read on 2026-12-20')

    timeline.dropFullDay('2026-12-18')
    expect(timeline.fullDays.value.size).toBe(0)
  })

  it('says it failed and leaves the day as it was', async () => {
    const { timeline } = await opened()
    server.rule = () => 'fail'
    expect(await timeline.loadFullDay('2026-12-18')).toBe('failed')
    expect(timeline.busyDays.value.size).toBe(0)
    expect(timeline.fullDays.value.size).toBe(0)
    expect(timeline.error.value).toBe(false)
  })

  it('forgets the whole day once nothing is left on it', async () => {
    const { timeline } = await opened()
    await timeline.loadFullDay('2026-12-18')
    server.days = FORTY.filter((day) => day !== '2026-12-18')
    expect(await timeline.loadFullDay('2026-12-18')).toBe('failed')
    expect(timeline.fullDays.value.size).toBe(0)
  })

  it('does not call a day failed that new filters took over from', async () => {
    const { request, timeline } = await opened()
    server.rule = () => 'hold'
    const loading = timeline.loadFullDay('2026-12-18')
    request.value = { ...ALL, libraryId: 3 }
    await nextTick()
    server.held[0]!.fail()
    expect(await loading).toBe('replaced')
  })

  it('forgets whole days when the filters change', async () => {
    const { request, timeline } = await opened()
    await timeline.loadFullDay('2026-12-18')
    request.value = { ...ALL, libraryId: 3 }
    await flush()
    expect(timeline.fullDays.value.size).toBe(0)
  })
})

describe('useTimeline refresh', () => {
  it('keeps the old days in place until their page is back, and reloads what is in view', async () => {
    const { timeline } = await opened()
    timeline.ensureRange(0, 5)
    await timeline.loadFullDay('2026-12-18')
    server.requests = []
    server.seconds = 999
    server.rule = () => 'hold'

    const done = timeline.refresh()
    await flush()
    expect(asked()).toEqual(['calendar'])
    expect(timeline.rows.value.filter((row) => row.kind === 'day')).toHaveLength(40)
    expect(timeline.days.value.get('2026-12-20')?.seconds).toBe(600)

    server.held[0]!.answer()
    await flush()
    expect(asked()).toEqual(['calendar', 'days after none', 'days/2026-12-18'])
    expect(timeline.days.value.get('2026-12-20')?.seconds).toBe(600)
    expect(timeline.fullDays.value.get('2026-12-18')?.seconds).toBe(600)

    server.held.slice(1).forEach(({ answer }) => answer())
    await done
    await flush()
    expect(timeline.days.value.get('2026-12-20')?.seconds).toBe(999)
    expect(timeline.fullDays.value.get('2026-12-18')?.seconds).toBe(999)
  })

  it('reloads a page further down when the reader gets back to it', async () => {
    const { timeline } = await opened()
    timeline.ensureRange(14, 20)
    await flush()
    timeline.ensureRange(0, 5)
    server.seconds = 999
    await timeline.refresh()
    await flush()
    expect(timeline.days.value.get('2026-12-06')?.seconds).toBe(600)

    timeline.ensureRange(14, 20)
    await flush()
    expect(timeline.days.value.get('2026-12-06')?.seconds).toBe(999)
  })

  it('takes a day out of the list once nothing is left on it', async () => {
    const { timeline } = await opened()
    timeline.ensureRange(0, 5)
    server.days = FORTY.filter((day) => day !== '2026-12-18')
    expect(await timeline.refresh()).toBe(true)
    const keys = timeline.rows.value.map((row) => row.key)
    expect(keys).not.toContain('2026-12-18')
    expect(keys).toContain('gap-2026-12-18')
  })

  it('gives a page that failed another chance', async () => {
    const { timeline } = await opened()
    server.rule = () => 'fail'
    timeline.ensureRange(14, 20)
    await flush()
    server.rule = () => 'answer'
    await timeline.refresh()
    await flush()
    expect(timeline.dayFailed(14)).toBe(false)
    expect(loadedDays(timeline)).toContain('2026-12-06')
  })

  it('leaves the list on screen when the server does not answer', async () => {
    const { timeline } = await opened()
    server.rule = () => 'fail'
    expect(await timeline.refresh()).toBe(false)
    expect(timeline.error.value).toBe(false)
    expect(timeline.rows.value.filter((row) => row.kind === 'day')).toHaveLength(40)
    expect(timeline.days.value.get('2026-12-20')?.seconds).toBe(600)
  })

  // The refresh cancels the change still loading and keeps the old order, while pages are asked for in the new one.
  it('ends in the order asked for when it runs while that order is still loading', async () => {
    const { request, timeline } = await opened()
    server.rule = () => 'hold'
    request.value = { ...ALL, order: 'oldest' }
    await nextTick()
    server.rule = () => 'answer'
    await timeline.refresh()
    await flush()
    expect(timeline.rows.value.find((row) => row.kind === 'day')?.key).toBe('2026-11-11')
  })
})
