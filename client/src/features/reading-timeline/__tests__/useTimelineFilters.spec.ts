import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { defineComponent, h, nextTick } from 'vue'
import { createMemoryHistory, createRouter, RouterView, type LocationQuery } from 'vue-router'
import { READING_SESSION_SOURCES } from '@bookorbit/types'
import {
  dayFromQuery,
  filtersFromQuery,
  queryFromFilters,
  TIMELINE_SEARCH_MAX,
  useTimelineFilters,
  type TimelineFilters,
} from '../composables/useTimelineFilters'

const NONE: TimelineFilters = { libraryId: null, search: '', bookId: null, medium: null, device: null, order: 'newest' }

describe('filtersFromQuery', () => {
  it('reads every filter from the address', () => {
    expect(filtersFromQuery({ library: '3', search: 'night owl', book: '40', medium: 'listening', device: 'koreader', order: 'oldest' })).toEqual({
      libraryId: 3,
      search: 'night owl',
      bookId: 40,
      medium: 'listening',
      device: 'koreader',
      order: 'oldest',
    })
  })

  it('shows everything, newest first, for a plain address', () => {
    expect(filtersFromQuery({})).toEqual(NONE)
  })

  it.each([...READING_SESSION_SOURCES, 'unknown'])('knows the device %s', (device) => {
    expect(filtersFromQuery({ device }).device).toBe(device)
  })

  it.each<[string, LocationQuery]>([
    ['ids that are not numbers', { library: 'novels', book: '12abc' }],
    ['ids no row can have', { library: '0', book: '-4' }],
    ['half ids', { library: '1.5', book: '2.5' }],
    ['empty values', { library: '', book: '', medium: '', device: '', order: '' }],
    ['names without a value', { library: null, search: null, book: null, medium: null, device: null, order: null }],
    ['words it does not know', { medium: 'watching', device: 'toaster', order: 'random', colour: 'red' }],
  ])('ignores %s', (_what, query) => {
    expect(filtersFromQuery(query)).toEqual(NONE)
  })

  it('cuts a search the server would refuse for its length', () => {
    expect(filtersFromQuery({ search: 'x'.repeat(500) }).search).toHaveLength(TIMELINE_SEARCH_MAX)
  })

  it('takes the first of a repeated value', () => {
    expect(filtersFromQuery({ library: ['3', '4'], medium: ['reading', 'listening'] })).toMatchObject({ libraryId: 3, medium: 'reading' })
  })
})

describe('queryFromFilters', () => {
  it('leaves defaults and blank searches out of the address', () => {
    expect(queryFromFilters(NONE)).toEqual({})
    expect(queryFromFilters({ ...NONE, search: '   ' })).toEqual({})
  })

  it('writes an address that reads back as the same filters', () => {
    const filters: TimelineFilters = { libraryId: 3, search: 'dune', bookId: 40, medium: 'reading', device: 'unknown', order: 'oldest' }
    const query = queryFromFilters(filters)
    expect(query).toEqual({ library: '3', search: 'dune', book: '40', medium: 'reading', device: 'unknown', order: 'oldest' })
    expect(filtersFromQuery(query as LocationQuery)).toEqual(filters)
  })
})

describe('dayFromQuery', () => {
  it('reads the day a link opens on', () => {
    expect(dayFromQuery({ day: '2026-12-18' })).toBe('2026-12-18')
  })

  it.each([undefined, null, '', 'today', '2026-12', '2026-1-5', '2026-12-18T10:00:00Z'])('ignores %s', (day) => {
    expect(dayFromQuery(day === undefined ? {} : { day })).toBeNull()
  })
})

describe('useTimelineFilters', () => {
  let page: VueWrapper | null = null

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  })

  afterEach(() => {
    page?.unmount()
    page = null
    vi.useRealTimers()
  })

  async function settle(milliseconds = 0) {
    await nextTick()
    await vi.advanceTimersByTimeAsync(milliseconds)
    for (let turn = 0; turn < 10; turn++) await nextTick()
  }

  async function open(path: string) {
    const blank = { template: '<div />' }
    let state!: ReturnType<typeof useTimelineFilters>
    const Page = defineComponent({
      setup() {
        state = useTimelineFilters()
        return () => h('div')
      },
    })
    /** The page whose code takes half a second to arrive. */
    const slow = () => new Promise<typeof blank>((resolve) => setTimeout(() => resolve(blank), 500))
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/timeline', name: 'reading-timeline', component: Page },
        { path: '/history', name: 'reading-history', component: blank },
        { path: '/statistics', name: 'statistics', component: slow },
      ],
    })
    await router.push(path)
    const replace = vi.spyOn(router, 'replace')
    page = mount(RouterView, { global: { plugins: [router] } })
    return { ...state, router, replace, address: () => router.currentRoute.value.fullPath }
  }

  it('opens with the filters in the address', async () => {
    const { filters } = await open('/timeline?library=3&medium=listening&order=oldest')
    expect(filters).toEqual({ ...NONE, libraryId: 3, medium: 'listening', order: 'oldest' })
  })

  it('keeps the address in step with the filters and plain without them', async () => {
    const { filters, address } = await open('/timeline')

    filters.libraryId = 3
    filters.device = 'kobo'
    await settle()
    expect(address()).toBe('/timeline?library=3&device=kobo')

    filters.libraryId = null
    filters.device = null
    await settle()
    expect(address()).toBe('/timeline')
  })

  it('drops what it could not read once a filter changes', async () => {
    const { filters, address } = await open('/timeline?medium=watching')
    filters.bookId = 40
    await settle()
    expect(address()).toBe('/timeline?book=40')
  })

  it('writes a search once the reader pauses, not at every letter', async () => {
    const { filters, address, replace } = await open('/timeline')

    for (const text of ['d', 'du', 'dun', 'dune']) {
      filters.search = text
      await settle(100)
    }
    expect(address()).toBe('/timeline')

    await settle(300)
    expect(address()).toBe('/timeline?search=dune')
    expect(replace).toHaveBeenCalledTimes(1)
  })

  // Writing the trimmed search to the address reads it back into the box, so "dune messiah" typed with
  // a pause after the space becomes "dunemessiah".
  it('leaves a space the reader just typed in the search box', async () => {
    const { filters, address } = await open('/timeline')
    filters.search = 'dune '
    await settle(300)
    expect(address()).toBe('/timeline?search=dune')
    expect(filters.search).toBe('dune ')
  })

  it('follows a link that changes the filters while the page is open', async () => {
    const { filters, router } = await open('/timeline?library=3')
    await router.push('/timeline?book=40&order=oldest')
    await settle()
    expect(filters).toEqual({ ...NONE, bookId: 40, order: 'oldest' })
  })

  it('leaves other pages alone when the reader moves on', async () => {
    const { filters, router, address } = await open('/timeline?library=3')
    filters.search = 'dune'
    await settle(100)
    await router.push('/history?library=9')
    await settle(300)
    expect(address()).toBe('/history?library=9')
    expect(filters).toMatchObject({ libraryId: 3, search: 'dune' })
  })

  it('does not hold the reader back when the next page is slow to arrive', async () => {
    const { filters, router, address } = await open('/timeline')
    filters.search = 'dune'
    await settle(80)
    void router.push('/statistics')
    await settle(600)
    expect(address()).toBe('/statistics')
  })

  it('clears every filter but the order', async () => {
    const { filters, clear, address } = await open('/timeline?library=3&search=dune&book=40&medium=reading&device=kobo&order=oldest')
    clear()
    await settle(300)
    expect(filters).toEqual({ ...NONE, order: 'oldest' })
    expect(address()).toBe('/timeline?order=oldest')
  })

  it('keeps the day a link asked for until it is used, then takes it out of the address once', async () => {
    const { filters, dropDay, address, replace } = await open('/timeline?day=2026-12-18')

    filters.libraryId = 3
    await settle()
    expect(address()).toBe('/timeline?library=3&day=2026-12-18')

    dropDay()
    await settle()
    expect(address()).toBe('/timeline?library=3')
    expect(filters.libraryId).toBe(3)

    replace.mockClear()
    dropDay()
    expect(replace).not.toHaveBeenCalled()
  })
})
