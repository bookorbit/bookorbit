import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, KeepAlive, reactive, ref } from 'vue'
import { flushPromises, mount, RouterLinkStub, type VueWrapper } from '@vue/test-utils'
import type { SeriesPage, SeriesSummary } from '@bookorbit/types'
import type { fetchSeries } from '../api/series'
import SeriesGridCard from '../components/SeriesGridCard.vue'
import SeriesIndexTable from '../components/SeriesIndexTable.vue'
import SeriesStatusTabs from '../components/SeriesStatusTabs.vue'
import MagazinesView from './MagazinesView.vue'
import SeriesView from './SeriesView.vue'

const mocks = vi.hoisted(() => ({
  route: null as unknown as { name: string; params: Record<string, string>; query: Record<string, unknown>; fullPath: string },
  push: vi.fn<(to: unknown) => Promise<void>>(),
  replace: vi.fn<(to: unknown) => Promise<void>>(),
  fetchSeries: vi.fn<typeof fetchSeries>(),
  features: new Set<string>(),
  stored: {} as Record<string, unknown>,
  storageSet: vi.fn<(key: string, value: unknown) => void>(),
  booksChanged: null as (() => void) | null,
}))

vi.mock('vue-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('vue-router')>()),
  useRoute: () => mocks.route,
  useRouter: () => ({ push: mocks.push, replace: mocks.replace }),
}))
vi.mock('../api/series', () => ({ fetchSeries: mocks.fetchSeries }))
vi.mock('@/features/library/composables/useLibraries', () => ({
  useLibraries: () => ({ libraries: ref([{ id: 5, name: 'Magazines' }]), fetchLibraries: async () => {} }),
}))
vi.mock('@/features/settings/composables/useAppInfo', () => ({
  useAppInfo: () => ({ ensureAppInfo: async () => {}, supportsFeature: (feature: string) => mocks.features.has(feature) }),
}))
vi.mock('@/features/book/composables/useBookEvents', () => ({
  useBookEvents: () => ({
    onBooksChanged: (handler: () => void) => {
      mocks.booksChanged = handler
      return () => {}
    },
  }),
}))
vi.mock('@/services/storage', () => ({
  storage: {
    get: (key: string, fallback: unknown) => mocks.stored[key] ?? fallback,
    set: mocks.storageSet,
    remove: () => {},
  },
}))

let intersect: (() => void) | null = null
class MockIntersectionObserver {
  constructor(callback: IntersectionObserverCallback) {
    intersect = () => callback([{ isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver)
  }
  observe() {}
  unobserve() {}
  disconnect() {}
}
class MockResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

function magazine(id: number, overrides: Partial<SeriesSummary> = {}): SeriesSummary {
  return {
    id,
    name: `Magazine ${id}`,
    kind: 'periodical',
    bookCount: 3,
    readCount: 1,
    readingCount: 0,
    authors: [],
    coverBookIds: [id * 10],
    lastAddedAt: null,
    libraryNames: ['Magazines'],
    expectedBookCount: null,
    ownedVolumeCount: 3,
    readVolumeCount: 1,
    readingVolumeCount: 0,
    volumes: [],
    volumesTruncated: false,
    gaps: [],
    gapCount: 0,
    nextBookId: null,
    nextIndex: null,
    nextTitle: null,
    latestIssue: null,
    firstYear: 1926,
    lastYear: 1930,
    ...overrides,
  }
}

function page(items: SeriesSummary[], total = items.length): SeriesPage {
  return { items, total, page: 0, size: 50, facets: { all: total, notStarted: 0, inProgress: total, complete: 0, hasGaps: 0 } }
}

const stubs = {
  BrowseHeader: { props: ['title'], template: '<header><h1>{{ title }}</h1><slot name="facts" /><slot name="bar" /></header>' },
  BrowseInlineGroup: { template: '<div><slot /></div>' },
  Popover: { template: '<div><slot /></div>' },
  PopoverAnchor: { template: '<div><slot /></div>' },
  PopoverTrigger: { template: '<div><slot /></div>' },
  PopoverContent: { template: '<div><slot /></div>' },
  BookCoverArtwork: true,
  RouterLink: RouterLinkStub,
}

let wrapper: VueWrapper

async function mountView(view: typeof MagazinesView | typeof SeriesView = MagazinesView) {
  wrapper = mount(view, { global: { stubs } })
  await flushPromises()
  return wrapper
}

/** The page as the app holds it: kept alive while another page is shown. */
async function mountKeptAlive() {
  const shown = ref(true)
  const Host = defineComponent(() => () => h(KeepAlive, () => (shown.value ? h(MagazinesView) : h('i'))))
  wrapper = mount(Host, { global: { stubs } })
  await flushPromises()
  return async (value: boolean, query: Record<string, unknown> = {}) => {
    mocks.route.name = value ? 'magazines' : 'book-detail'
    mocks.route.query = query
    shown.value = value
    await flushPromises()
  }
}

const requests = () => mocks.fetchSeries.mock.calls.map(([query]) => query)

describe('MagazinesView', () => {
  beforeEach(() => {
    vi.stubGlobal('IntersectionObserver', MockIntersectionObserver)
    vi.stubGlobal('ResizeObserver', MockResizeObserver)
    intersect = null
    mocks.route = reactive({ name: 'magazines', params: {}, query: {}, fullPath: '/magazines' })
    mocks.features = new Set(['magazines'])
    mocks.stored = {}
    mocks.push.mockResolvedValue()
    mocks.replace.mockResolvedValue()
    mocks.fetchSeries.mockReset()
    mocks.fetchSeries.mockResolvedValue(page([magazine(1), magazine(2)]))
  })

  afterEach(() => {
    wrapper.unmount()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  it('lists magazines, and only magazines', async () => {
    await mountView()

    expect(requests()).toHaveLength(1)
    expect(requests()[0]).toMatchObject({ kind: 'periodical', sort: 'name', order: 'asc', page: 0 })
    expect(wrapper.get('h1').text()).toBe('Magazines')
    expect(wrapper.get('header').text()).toContain('2 magazines')
    expect(wrapper.findAllComponents(SeriesGridCard)).toHaveLength(2)
    expect(wrapper.findComponent(SeriesStatusTabs).text()).not.toMatch(/gaps|complete/i)
  })

  it('remembers its own view, apart from the series page', async () => {
    mocks.stored = { 'bookorbit:seriesViewMode': 'cards', 'bookorbit:magazinesViewMode': 'list' }
    await mountView()

    expect(wrapper.findComponent(SeriesIndexTable).exists()).toBe(true)

    await wrapper.get('button[aria-label="Grid view"]').trigger('click')
    expect(mocks.storageSet).toHaveBeenCalledWith('bookorbit:magazinesViewMode', 'cards')
    expect(mocks.storageSet.mock.calls.some(([key]) => key.startsWith('bookorbit:series'))).toBe(false)
  })

  it('opens a magazine on its own page and says where the reader came from', async () => {
    await mountView()

    await wrapper.findAllComponents(SeriesGridCard)[1]!.get('a').trigger('click')

    expect(mocks.push).toHaveBeenCalledWith({ name: 'magazine-detail', params: { seriesId: 2 }, query: { from: '/magazines' } })
  })

  it('takes its filters from the address', async () => {
    mocks.route.query = { q: 'amazing', sort: 'latestIssue', order: 'desc', completionStatus: 'in_progress', libraryId: '5' }
    await mountView()

    expect(requests()).toHaveLength(1)
    expect(requests()[0]).toMatchObject({ q: 'amazing', sort: 'latestIssue', order: 'desc', completionStatus: 'in_progress', libraryId: 5 })
  })

  it('ignores what does not apply to magazines in the address', async () => {
    mocks.route.query = { completionStatus: 'has_gaps', sort: 'nonsense', order: 'sideways', libraryId: '-4' }
    await mountView()

    expect(requests()[0]).toMatchObject({ completionStatus: null, sort: 'name', order: 'asc', libraryId: null })
  })

  it('writes a changed sort to the magazines address', async () => {
    mocks.stored = { 'bookorbit:magazinesViewMode': 'list' }
    await mountView()

    const header = wrapper
      .findComponent(SeriesIndexTable)
      .findAll('button')
      .find((button) => button.text().startsWith('Latest issue'))!
    await header.trigger('click')
    await flushPromises()

    expect(mocks.replace).toHaveBeenLastCalledWith({ name: 'magazines', query: expect.objectContaining({ sort: 'latestIssue', order: 'desc' }) })
    expect(requests().at(-1)).toMatchObject({ sort: 'latestIssue', order: 'desc', page: 0 })
  })

  it('does not pull a reader back who left while a search was settling', async () => {
    await mountView()
    vi.useFakeTimers()

    await wrapper.get('input').setValue('weird')
    mocks.route.name = 'series'
    mocks.replace.mockClear()
    await vi.advanceTimersByTimeAsync(400)

    expect(mocks.replace).not.toHaveBeenCalled()
  })

  it('says how magazines get here when there are none', async () => {
    mocks.fetchSeries.mockResolvedValue(page([]))
    await mountView()

    expect(wrapper.text()).toContain('No magazines yet.')
    expect(wrapper.text()).toContain('library')
  })

  it('offers to clear the filters when they match nothing', async () => {
    mocks.route.query = { q: 'zzz' }
    mocks.fetchSeries.mockResolvedValue(page([]))
    await mountView()

    expect(wrapper.text()).not.toContain('No magazines yet.')
    const clear = wrapper.findAll('main button').find((button) => button.text().includes('Clear'))!
    await clear.trigger('click')
    await flushPromises()

    expect(requests().at(-1)!.q).toBeUndefined()
  })

  it('reports a failed load once, and tries again only when asked', async () => {
    mocks.fetchSeries.mockRejectedValue(new Error('boom'))
    await mountView()

    expect(wrapper.get('[role="alert"]').text()).toBe("Couldn't load the magazines.")
    expect(wrapper.text()).not.toContain('No magazines yet.')
    intersect?.()
    await flushPromises()
    expect(requests()).toHaveLength(1)

    mocks.fetchSeries.mockResolvedValue(page([magazine(1)]))
    await wrapper
      .findAll('main button')
      .find((button) => button.text() === 'Retry')!
      .trigger('click')
    await flushPromises()

    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(wrapper.findAllComponents(SeriesGridCard)).toHaveLength(1)
  })

  it('keeps the rows on screen when a later page fails, and retries that page', async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ top: 99999 } as DOMRect)
    mocks.fetchSeries.mockResolvedValueOnce(page([magazine(1), magazine(2)], 3))
    await mountView()

    mocks.fetchSeries.mockRejectedValueOnce(new Error('boom'))
    intersect?.()
    await flushPromises()
    expect(wrapper.findAllComponents(SeriesGridCard)).toHaveLength(2)
    intersect?.()
    await flushPromises()
    expect(requests()).toHaveLength(2)

    mocks.fetchSeries.mockResolvedValueOnce(page([magazine(3)], 3))
    await wrapper
      .findAll('main button')
      .find((button) => button.text() === 'Retry')!
      .trigger('click')
    await flushPromises()

    expect(requests().at(-1)!.page).toBe(1)
    expect(wrapper.findAllComponents(SeriesGridCard)).toHaveLength(3)
    vi.restoreAllMocks()
  })

  it('tells a screen reader what a filter left', async () => {
    await mountView()
    mocks.fetchSeries.mockResolvedValue(page([magazine(1)]))

    await wrapper.findComponent(SeriesStatusTabs).findAll('button')[1]!.trigger('click')
    await flushPromises()

    expect(wrapper.get('main').element.previousElementSibling?.getAttribute('role')).toBe('status')
    expect(wrapper.get('[role="status"]').text()).toBe('1 magazine')
  })

  it('comes back as it was left, without asking again when nothing changed', async () => {
    const show = await mountKeptAlive()

    await show(false)
    await show(true)

    expect(requests()).toHaveLength(1)
    expect(wrapper.findAllComponents(SeriesGridCard)).toHaveLength(2)
  })

  it('reads its rows again when books changed while it was away', async () => {
    const show = await mountKeptAlive()

    await show(false)
    mocks.booksChanged?.()
    mocks.fetchSeries.mockResolvedValue(page([magazine(1), magazine(2), magazine(3)]))
    await show(true)

    expect(requests()).toHaveLength(2)
    expect(wrapper.findAllComponents(SeriesGridCard)).toHaveLength(3)
  })

  it('follows a link that names filters when it is already open', async () => {
    const show = await mountKeptAlive()

    await show(false)
    await show(true, { completionStatus: 'not_started' })

    expect(requests()).toHaveLength(2)
    expect(requests()[1]).toMatchObject({ completionStatus: 'not_started', page: 0 })
  })
})

describe('SeriesView beside magazines', () => {
  beforeEach(() => {
    vi.stubGlobal('IntersectionObserver', MockIntersectionObserver)
    vi.stubGlobal('ResizeObserver', MockResizeObserver)
    mocks.route = reactive({ name: 'series', params: {}, query: {}, fullPath: '/series' })
    mocks.stored = {}
    mocks.fetchSeries.mockReset()
    mocks.fetchSeries.mockResolvedValue(page([magazine(1, { kind: 'books', name: 'Discworld' })]))
  })

  afterEach(() => {
    wrapper.unmount()
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  it('leaves magazines out where the server knows them', async () => {
    mocks.features = new Set(['magazines'])
    await mountView(SeriesView)

    expect(requests().map((query) => query.kind)).toEqual(['books'])
    expect(wrapper.findComponent(SeriesStatusTabs).text()).toMatch(/Gaps/)
  })

  it('sends no kind to an older server, which would refuse it', async () => {
    mocks.features = new Set()
    await mountView(SeriesView)

    expect(requests().map((query) => query.kind)).toEqual([undefined])
  })

  it('has no sort by newest issue', async () => {
    mocks.features = new Set(['magazines'])
    mocks.route.query = { sort: 'latestIssue' }
    await mountView(SeriesView)

    expect(requests()[0]!.sort).toBe('name')
  })
})
