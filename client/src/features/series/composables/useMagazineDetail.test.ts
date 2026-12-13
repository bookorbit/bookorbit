import { beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import type { BookCard, SeriesDetail, SeriesIssueGroup, SeriesUndatedGroup } from '@bookorbit/types'
import type { SortDirection } from '../types/series'
import { useMagazineDetail } from './useMagazineDetail'
import type { MagazineSort } from './useMagazineViewPreference'

const mocks = vi.hoisted(() => ({
  fetchSeriesBooks: vi.fn<(id: number, options: Record<string, unknown>) => Promise<unknown>>(),
  fetchSeriesYears: vi.fn<(id: number, options: Record<string, unknown>) => Promise<unknown>>(),
}))
vi.mock('../api/series', () => mocks)

type Shape = Record<string, number>

const state = { shape: {} as Shape, info: {} as Partial<SeriesDetail>, yearOnly: 0 }

function group(year: number | null, bookCount: number, readCount = 0): SeriesIssueGroup {
  return { year, bookCount, readCount, specialCount: 0, first: null, last: null, next: null, covers: [], runs: [] } as unknown as SeriesIssueGroup
}

const dated = () => Object.keys(state.shape).filter((key) => key !== 'none')
const issueTotal = () => Object.values(state.shape).reduce((sum, count) => sum + count, 0)

function years() {
  return {
    years: dated()
      .map(Number)
      .sort((a, b) => b - a)
      .map((year) => group(year, state.shape[year]!)),
    undated: state.shape.none ? ({ ...group(null, state.shape.none), needAnswerCount: 1 } as SeriesUndatedGroup) : null,
  }
}

/** Oldest first inside a year: 1928001, 1928002, ... The last `yearOnly` ones name no month and stay last in either direction. */
function booksOf(year: string, order: SortDirection): BookCard[] {
  const base = year === 'none' ? 9_000_000 : Number(year) * 1000
  const books = Array.from({ length: state.shape[year] ?? 0 }, (_, index) => ({
    id: base + index + 1,
    issue: { date: year === 'none' ? null : `${year}-01-${String(index + 1).padStart(2, '0')}`, number: String(index + 1) },
  })) as unknown as BookCard[]
  const special = books.splice(books.length - (year === 'none' ? 0 : state.yearOnly))
  for (const { issue } of special) Object.assign(issue!, { date: `${year}-01-01`, precision: 'year' })
  return order === 'desc' ? [...books.reverse(), ...special.reverse()] : [...books, ...special]
}

function answer(_id: number, options: Record<string, unknown>) {
  const { year, order, page, size } = options as { year?: number | 'none' | null; order: SortDirection; page: number; size: number }
  const keys = year != null ? [String(year)] : dated().sort((a, b) => (order === 'desc' ? Number(b) - Number(a) : Number(a) - Number(b)))
  const all = keys.flatMap((key) => booksOf(key, order))
  return Promise.resolve({
    items: all.slice(page * size, (page + 1) * size),
    total: year != null ? all.length : issueTotal(),
    seriesInfo: { id: 5, name: 'Weekly', kind: 'periodical', bookCount: issueTotal(), undatedCount: state.shape.none ?? 0, ...state.info },
  })
}

function setup(view: { sort?: MagazineSort; order?: SortDirection; byYear?: boolean } = {}) {
  const options = {
    seriesId: 5,
    sort: ref<MagazineSort>(view.sort ?? 'seriesIndex'),
    order: ref<SortDirection>(view.order ?? 'desc'),
    byYear: ref(view.byYear ?? true),
    libraryId: ref<number | null>(null),
  }
  const detail = effectScope().run(() => useMagazineDetail(options))!
  return { ...options, detail }
}

const keys = (detail: ReturnType<typeof useMagazineDetail>) => detail.rows.value.map((row) => `${row.key}${row.open ? '+' : ''}`)
const issueRequests = () => mocks.fetchSeriesBooks.mock.calls.map(([, options]) => options).filter((options) => options.size === 50)

beforeEach(() => {
  vi.clearAllMocks()
  state.shape = { 1926: 3, 1927: 4, 1928: 5 }
  state.info = {}
  state.yearOnly = 0
  mocks.fetchSeriesBooks.mockImplementation(answer)
  mocks.fetchSeriesYears.mockImplementation(async () => years())
})

describe('useMagazineDetail', () => {
  it('opens the newest year only, and reads no issue for it by itself', async () => {
    const { detail } = setup()
    await detail.load()
    expect(keys(detail)).toEqual(['1928+', '1927', '1926'])
    expect(detail.issueCount.value).toBe(12)
    expect(issueRequests()).toEqual([])
    await detail.rows.value[0]!.list!.ensure(0, 4)
    expect(issueRequests()).toMatchObject([{ year: 1928, page: 0, order: 'desc' }])
    expect(detail.rows.value[0]!.list!.at(0)?.id).toBe(1928005)
  })

  it('opens the newest year although another one holds the issue being read', async () => {
    state.info = { readingIssue: { bookId: 1926002 } as SeriesDetail['readingIssue'] }
    const { detail } = setup()
    await detail.load()
    expect(keys(detail)).toEqual(['1928+', '1927', '1926'])
  })

  it('opens hundreds of years without reading any issue', async () => {
    state.shape = Object.fromEntries(Array.from({ length: 300 }, (_, index) => [1700 + index, 12]))
    const { detail } = setup()
    await detail.load()
    detail.toggleAll()
    expect(detail.allOpen.value).toBe(true)
    expect(detail.rows.value.every((row) => row.list?.total.value === 12)).toBe(true)
    expect(issueRequests()).toEqual([])
    detail.toggleAll()
    expect(detail.rows.value.some((row) => row.open)).toBe(false)
  })

  it('keeps the issues of a row that is closed', async () => {
    const { detail } = setup()
    await detail.load()
    await detail.rows.value[0]!.list!.ensure(0, 4)
    detail.toggleRow(1928)
    detail.toggleRow(1928)
    await detail.rows.value[0]!.list!.ensure(0, 4)
    expect(issueRequests()).toHaveLength(1)
  })

  it('puts issues without a date on top, in one order whichever way the years run', async () => {
    state.shape = { none: 2, 1927: 1, 1928: 1 }
    const { detail, order } = setup()
    await detail.load()
    expect(keys(detail)).toEqual(['none', '1928+', '1927'])
    detail.toggleRow('none')
    await detail.rows.value[0]!.list!.ensure(0, 1)
    order.value = 'asc'
    await flushPromises()
    expect(keys(detail)).toEqual(['none+', '1927', '1928+'])
    expect(issueRequests()).toMatchObject([{ year: 'none', order: 'asc' }])
    expect(detail.undatedCount.value).toBe(2)
    expect(detail.allUndated.value).toBe(false)
  })

  it('turns a loaded year around without reading it again', async () => {
    const { detail, order } = setup()
    await detail.load()
    await detail.rows.value[0]!.list!.ensure(0, 4)
    order.value = 'asc'
    await flushPromises()
    const newest = detail.rows.value.at(-1)!
    expect(newest.key).toBe(1928)
    expect(newest.list!.at(0)?.id).toBe(1928001)
    expect(issueRequests()).toHaveLength(1)
  })

  it('reads a year again when some of its issues name only a year, which stay last in either order', async () => {
    state.yearOnly = 2
    const { detail, order } = setup()
    const shown = async () => {
      const { list } = detail.rows.value.find(({ key }) => key === 1928)!
      await list!.ensure(0, 4)
      return [0, 1, 2, 3, 4].map((position) => list!.at(position)?.id)
    }
    await detail.load()
    expect(await shown()).toEqual([1928003, 1928002, 1928001, 1928005, 1928004])
    order.value = 'asc'
    await flushPromises()
    expect(await shown()).toEqual([1928001, 1928002, 1928003, 1928004, 1928005])
    order.value = 'desc'
    await flushPromises()
    expect(await shown()).toEqual([1928003, 1928002, 1928001, 1928005, 1928004])
  })

  it('starts a half loaded year over when the order turns', async () => {
    state.shape = { 1928: 120 }
    const { detail, order } = setup()
    await detail.load()
    await detail.rows.value[0]!.list!.ensure(0, 10)
    order.value = 'asc'
    await flushPromises()
    const { list } = detail.rows.value[0]!
    expect(list!.at(0)).toBeUndefined()
    await list!.ensure(0, 10)
    expect(list!.at(0)?.id).toBe(1928001)
  })

  it('lists a magazine without any date flat, newest number first', async () => {
    state.shape = { none: 80 }
    const { detail } = setup()
    await detail.load()
    expect(detail.allUndated.value).toBe(true)
    expect(detail.showsRows.value).toBe(false)
    expect(detail.flat.value?.list.total.value).toBe(80)
    expect(issueRequests()).toMatchObject([{ sort: 'seriesIndex', order: 'desc', year: null, page: 0 }])
  })

  it('keeps the rows on screen until the flat list has its first issues', async () => {
    const { detail, byYear } = setup()
    await detail.load()
    byYear.value = false
    await Promise.resolve()
    expect(detail.showsRows.value).toBe(true)
    await flushPromises()
    expect(detail.showsRows.value).toBe(false)
    expect(detail.flat.value?.list.at(0)?.id).toBe(1928005)
    byYear.value = true
    await flushPromises()
    expect(detail.showsRows.value).toBe(true)
  })

  it('does not flash rows when it arrives on a remembered flat list', async () => {
    const { detail } = setup({ byYear: false })
    let release!: () => void
    mocks.fetchSeriesBooks.mockImplementation(async (id, options) => {
      if (options.size === 50) await new Promise<void>((resolve) => (release = resolve))
      return answer(id, options)
    })
    const loaded = detail.load()
    await flushPromises()
    expect(detail.info.value?.name).toBe('Weekly')
    expect(detail.showsRows.value).toBe(false)
    release()
    await loaded
    expect(detail.flat.value).not.toBeNull()
  })

  it('keeps open rows through a reload and reads their issues again', async () => {
    const { detail } = setup()
    await detail.load()
    detail.toggleRow(1926)
    await detail.rows.value[0]!.list!.ensure(0, 4)
    const unchanged = detail.rows.value[1]!.group
    state.shape = { 1926: 3, 1927: 4, 1928: 6, 1929: 1 }
    await detail.load()
    expect(keys(detail)).toEqual(['1929', '1928+', '1927', '1926+'])
    expect(detail.rows.value[2]!.group).toBe(unchanged)
    const { list } = detail.rows.value[1]!
    expect(list!.total.value).toBe(6)
    await list!.ensure(0, 5)
    expect(list!.at(0)?.id).toBe(1928006)
  })

  it('leaves every row closed through a reload when the reader closed them', async () => {
    const { detail } = setup()
    await detail.load()
    detail.toggleRow(1928)
    await detail.load()
    expect(keys(detail)).toEqual(['1928', '1927', '1926'])
  })

  it('opens the newest year again when another library has none of the open ones', async () => {
    const { detail, libraryId } = setup()
    await detail.load()
    state.shape = { 1950: 2, 1951: 2 }
    libraryId.value = 3
    await flushPromises()
    expect(keys(detail)).toEqual(['1951+', '1950'])
    expect(mocks.fetchSeriesYears).toHaveBeenLastCalledWith(5, { libraryId: 3 })
  })

  it('shows nothing for a library without issues, and finds its way back', async () => {
    const { detail, libraryId } = setup()
    await detail.load()
    const full = state.shape
    state.shape = {}
    libraryId.value = 3
    await flushPromises()
    expect(detail.issueCount.value).toBe(0)
    expect(detail.allUndated.value).toBe(false)
    state.shape = full
    libraryId.value = null
    await flushPromises()
    expect(keys(detail)).toEqual(['1928+', '1927', '1926'])
  })

  it('says so when another library cannot be read, and reads its own issues meanwhile', async () => {
    const { detail, libraryId } = setup()
    await detail.load()
    mocks.fetchSeriesYears.mockRejectedValueOnce(new Error('500'))
    libraryId.value = 3
    await flushPromises()
    expect(detail.switchFailed.value).toBe(true)

    detail.toggleRow(1927)
    await detail.rows.value[1]!.list!.ensure(0, 3)
    expect(issueRequests()).toMatchObject([{ year: 1927, libraryId: null }])

    libraryId.value = null
    expect(detail.switchFailed.value).toBe(false)
    await flushPromises()
    expect(detail.rows.value[1]!.list!.at(0)?.id).toBe(1927004)

    libraryId.value = 3
    await flushPromises()
    expect(detail.switchFailed.value).toBe(false)
    await detail.rows.value[0]!.list!.ensure(0, 4)
    expect(issueRequests().at(-1)).toMatchObject({ year: 1928, libraryId: 3 })
  })

  it('finds an issue in the first of the given libraries that has one', async () => {
    const { detail, libraryId } = setup()
    await detail.load()
    mocks.fetchSeriesBooks.mockImplementation(async (_id, { libraryId: library }) => ({ items: library === 8 ? [{ id: 77 }] : [] }))
    expect(await detail.findIssueIn([7, 8, 9])).toEqual({ id: 77 })
    expect(await detail.findIssueIn([7])).toBeNull()

    mocks.fetchSeriesBooks.mockImplementation(answer)
    libraryId.value = 3
    await flushPromises()
    mocks.fetchSeriesBooks.mockClear()
    expect(await detail.findIssueIn([7, 8])).toBeNull()
    expect(mocks.fetchSeriesBooks).not.toHaveBeenCalled()
  })

  it('lets only the latest answer in', async () => {
    const { detail, libraryId } = setup()
    let releaseOld!: (value: unknown) => void
    mocks.fetchSeriesYears.mockImplementationOnce(() => new Promise((resolve) => (releaseOld = resolve)))
    const old = detail.load()
    const oldYears = years()
    state.shape = { 1950: 2 }
    libraryId.value = 3
    await flushPromises()
    releaseOld(oldYears)
    await old
    expect(keys(detail)).toEqual(['1950+'])
  })

  it('hands a book series on without reading years into rows', async () => {
    state.info = { kind: 'books' }
    mocks.fetchSeriesYears.mockRejectedValue(new Error('404'))
    const { detail } = setup()
    await detail.load()
    expect(detail.info.value?.kind).toBe('books')
    expect(detail.failed.value).toBe(false)
    expect(detail.rows.value).toEqual([])
  })

  it('tells a missing magazine from a failed answer', async () => {
    const { detail } = setup()
    mocks.fetchSeriesBooks.mockRejectedValueOnce(new Error('Failed to fetch series books: 500'))
    await detail.load()
    expect([detail.failed.value, detail.notFound.value]).toEqual([true, false])
    mocks.fetchSeriesBooks.mockRejectedValueOnce(new Error('Failed to fetch series books: 404'))
    await detail.load()
    expect(detail.notFound.value).toBe(true)
    await detail.load()
    expect([detail.failed.value, detail.notFound.value]).toEqual([false, false])
  })
})
