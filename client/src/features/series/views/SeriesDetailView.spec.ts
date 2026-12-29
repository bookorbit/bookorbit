import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, defineComponent, nextTick, reactive, ref, type PropType } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import type { BookCard, SeriesBookSort, SeriesDetail } from '@bookorbit/types'
import SeriesDetailView from './SeriesDetailView.vue'
import SeriesCompletionBar from '../components/SeriesCompletionBar.vue'

const GROUP_BY_MEDIA_STORAGE_KEY = 'bookorbit:series-detail:group-by-media'

class MockIntersectionObserver {
  static instances: MockIntersectionObserver[] = []
  constructor() {
    MockIntersectionObserver.instances.push(this)
  }
  observe = vi.fn<(target: Element) => void>()
  unobserve = vi.fn<(target: Element) => void>()
  disconnect = vi.fn<() => void>()
  takeRecords = vi.fn<() => IntersectionObserverEntry[]>(() => [])
}

const mocks = vi.hoisted(() => ({
  route: null as unknown as { params: { seriesId: string }; query: Record<string, unknown> },
  routerPush: vi.fn<(to: unknown) => Promise<void>>(),
  routerReplace: vi.fn<(to: unknown) => Promise<void>>(),
  fetchLibraries: vi.fn<() => Promise<void>>(),
  setBookContext: vi.fn<(ids: number[], total: number) => void>(),
  loadBooks: vi.fn<(input?: unknown) => Promise<void>>(),
  seriesInfo: null as unknown as { value: SeriesDetail | null },
  items: null as unknown as { value: BookCard[] },
  total: null as unknown as { value: number },
  loading: null as unknown as { value: boolean },
  error: null as unknown as { value: string | null },
  notFound: null as unknown as { value: boolean },
  hasMore: null as unknown as { value: boolean },
  sort: null as unknown as { value: SeriesBookSort },
  order: null as unknown as { value: 'asc' | 'desc' },
  libraryId: null as unknown as { value: number | null },
  unit: null as unknown as { value: 'volume' | 'chapter' | null },
  fetchSeriesBooks: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  api: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  publicationSortSupported: null as unknown as { value: boolean },
  readOnlyLibraryIds: new Set<number>(),
}))

vi.mock('vue-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('vue-router')>()
  return {
    ...actual,
    useRoute: () => mocks.route,
    useRouter: () => ({ push: mocks.routerPush, replace: mocks.routerReplace }),
  }
})

vi.mock('@/features/auth/composables/usePermissions', () => ({
  usePermissions: () => ({ hasPermission: () => true }),
}))

vi.mock('@/features/library/composables/useLibraryPermissions', () => ({
  useLibraryPermissions: () => ({
    hasLibraryPermission: (_permission: string, libraryId: number | null | undefined) =>
      libraryId == null || !mocks.readOnlyLibraryIds.has(libraryId),
    hasPermissionInAnyLibrary: () => true,
  }),
}))

vi.mock('@/features/book/composables/useBookNavigation', () => ({
  useBookNavigation: () => ({ setBookContext: mocks.setBookContext }),
}))

vi.mock('@/features/book/composables/useCoverVersions', () => ({
  useCoverVersions: () => ({
    coverUrl: (bookId: number, _type?: string, version?: string) => (version ? `/covers/${bookId}?v=${version}` : `/covers/${bookId}`),
  }),
}))

vi.mock('@/composables/useDisplaySettings', () => ({
  useDisplaySettings: () => ({
    portraitCoverSize: ref(160),
    gridGap: ref(16),
    bookCoverDisplayMode: ref('blurred-fit'),
    gridCardPrimaryLabel: ref('hidden'),
    gridCardSecondaryLabel: ref('hidden'),
  }),
}))

vi.mock('@/features/library/composables/useLibraries', () => ({
  useLibraries: () => ({
    libraries: ref([]),
    fetchLibraries: mocks.fetchLibraries,
  }),
}))

vi.mock('@/features/settings/composables/useAppInfo', () => ({
  useAppInfo: () => ({
    ensureAppInfo: async () => {},
    supportsFeature: (feature: string) => feature === 'series-publication-date-sort' && mocks.publicationSortSupported.value,
  }),
}))

vi.mock('@/composables/usePageTitle', () => ({
  usePageTitle: () => undefined,
}))

vi.mock('@/features/book/composables/useSafeHtml', () => ({
  useSafeHtml: () => ref(''),
}))

vi.mock('../api/series', () => ({
  fetchSeriesBooks: (...args: unknown[]) => mocks.fetchSeriesBooks(...args),
}))

vi.mock('@/lib/api', () => ({
  api: (...args: unknown[]) => mocks.api(...args),
}))

// The card menus' Up Next item loads the whole audiobook player, which these views never open.
vi.mock('@/features/audio-player/components/UpNextMenuItem.vue', () => ({
  default: { name: 'UpNextMenuItem', render: () => null },
}))

vi.mock('@/features/book/composables/useCawpileSetting', () => ({
  useCawpileSetting: () => ({ enabled: { value: false } }),
}))

vi.mock('../composables/useSeriesDetail', async () => {
  const { seriesHasMixedUnits } = await import('../lib/series-unit-label')
  return {
    useSeriesDetail: () => ({
      seriesInfo: mocks.seriesInfo,
      items: mocks.items,
      total: mocks.total,
      loading: mocks.loading,
      error: mocks.error,
      notFound: mocks.notFound,
      hasMore: mocks.hasMore,
      sort: mocks.sort,
      order: mocks.order,
      libraryId: mocks.libraryId,
      unit: mocks.unit,
      unitCounts: computed(() => mocks.seriesInfo.value?.unitCounts ?? null),
      hasUnitTabs: computed(() => seriesHasMixedUnits(mocks.seriesInfo.value?.unitCounts)),
      load: mocks.loadBooks,
    }),
  }
})

function makeBook(overrides: Partial<BookCard> = {}): BookCard {
  return {
    id: 1,
    status: 'present',
    coverAspectRatio: '2/3',
    title: 'Series Book',
    authors: ['Author'],
    seriesId: 42,
    seriesName: 'The Series',
    seriesIndex: '1',
    files: [],
    publishedDate: null,
    publishedYear: null,
    language: null,
    genres: [],
    tags: [],
    rating: null,
    readingProgress: null,
    readStatus: null,
    addedAt: '2026-01-01T00:00:00.000Z',
    updatedAt: null,
    coverVersion: 'legacy:2026-01-01T00:00:00.000Z',
    metadataScore: null,
    hasCover: false,
    hasMetadataLocks: false,
    lockedFields: [],
    subtitle: null,
    publisher: null,
    pageCount: null,
    isbn13: null,
    narrators: [],
    customMetadata: [],
    ...overrides,
  }
}

function makeSeriesInfo(overrides: Partial<SeriesDetail> = {}): SeriesDetail {
  return {
    id: 42,
    name: 'The Series',
    bookCount: 1,
    readCount: 0,
    authors: ['Author'],
    possibleGaps: [],
    expectedBookCount: null,
    ...overrides,
  }
}

const VirtualBookGridStub = defineComponent({
  name: 'VirtualBookGrid',
  props: {
    books: {
      type: Array as PropType<BookCard[]>,
      required: true,
    },
    mediaKind: {
      type: String,
      default: null,
    },
  },
  emits: ['action', 'update:book'],
  setup(props) {
    const bookIds = computed(() => props.books.map((book) => book.id).join(','))
    return { bookIds }
  },
  template: `
    <div data-testid="virtual-book-grid" :data-book-ids="bookIds" :data-media-kind="mediaKind || ''">
      <button v-for="book in books" :key="'add-' + book.id" :data-testid="'grid-add-action-' + book.id" @click="$emit('action', book, 'add-to-collection')">
        add
      </button>
      <button v-for="book in books" :key="'quick-' + book.id" :data-testid="'grid-quick-action-' + book.id" @click="$emit('action', book, 'quick-view')">
        quick
      </button>
    </div>
  `,
})

const BookCoverArtworkStub = defineComponent({
  name: 'BookCoverArtwork',
  props: {
    mode: {
      type: String,
      default: undefined,
    },
    frameAspectRatio: {
      type: String,
      default: undefined,
    },
  },
  emits: ['load', 'error'],
  template: '<div data-testid="lead-cover-artwork" :data-mode="mode ?? \'\'" :data-frame-aspect-ratio="frameAspectRatio ?? \'\'" />',
})

const AddToCollectionSheetStub = defineComponent({
  name: 'AddToCollectionSheet',
  props: {
    open: {
      type: Boolean,
      required: true,
    },
    selectionPayload: {
      type: Object as PropType<{ bookIds?: number[] }>,
      required: true,
    },
  },
  emits: ['update:open'],
  computed: {
    bookIds(): number[] {
      return this.selectionPayload.bookIds ?? []
    },
  },
  template: `
    <div data-testid="collection-sheet" :data-open="open ? 'true' : 'false'" :data-book-ids="bookIds.join(',')">
      <button data-testid="collection-sheet-close" @click="$emit('update:open', false)">close</button>
    </div>
  `,
})

const BookQuickViewStub = defineComponent({
  name: 'BookQuickView',
  props: {
    bookId: {
      type: Number,
      default: null,
    },
    open: {
      type: Boolean,
      required: true,
    },
  },
  emits: ['update:open', 'action'],
  template: `
    <div data-testid="quick-view" :data-open="open ? 'true' : 'false'" :data-book-id="bookId ?? ''">
      <button data-testid="quick-view-action-add" @click="$emit('action', 'add-to-collection')">add</button>
    </div>
  `,
})

function mountView() {
  return mount(SeriesDetailView, {
    global: {
      stubs: {
        VirtualBookGrid: VirtualBookGridStub,
        AddToCollectionSheet: AddToCollectionSheetStub,
        BookCoverArtwork: BookCoverArtworkStub,
        BookQuickView: BookQuickViewStub,
        EntityNotFound: true,
        SeriesCompletionBar: true,
        SeriesGapBanner: true,
      },
    },
  })
}

describe('SeriesDetailView', () => {
  beforeEach(() => {
    localStorage.clear()

    mocks.route = reactive({
      params: { seriesId: '42' },
      query: {},
    })

    mocks.seriesInfo = ref(makeSeriesInfo())
    mocks.items = ref([makeBook({ id: 7 })])
    mocks.total = ref(1)
    mocks.loading = ref(false)
    mocks.error = ref<string | null>(null)
    mocks.notFound = ref(false)
    mocks.hasMore = ref(false)
    mocks.sort = ref('seriesIndex')
    mocks.order = ref('asc')
    mocks.libraryId = ref<number | null>(null)
    mocks.unit = ref<'volume' | 'chapter' | null>(null)
    mocks.publicationSortSupported = ref(false)

    mocks.readOnlyLibraryIds.clear()
    mocks.routerPush.mockReset()
    mocks.routerPush.mockResolvedValue(undefined)
    mocks.routerReplace.mockReset()
    mocks.routerReplace.mockResolvedValue(undefined)
    mocks.fetchLibraries.mockReset()
    mocks.fetchLibraries.mockResolvedValue(undefined)
    mocks.setBookContext.mockReset()
    mocks.loadBooks.mockReset()
    mocks.loadBooks.mockResolvedValue(undefined)
    mocks.fetchSeriesBooks.mockReset()
    mocks.fetchSeriesBooks.mockResolvedValue({
      items: [makeBook({ id: 7, seriesIndex: '1' })],
      total: 1,
      page: 0,
      size: 8,
      seriesInfo: makeSeriesInfo(),
    })
    mocks.api.mockReset()
    mocks.api.mockResolvedValue({ ok: false })

    MockIntersectionObserver.instances = []
    vi.stubGlobal('IntersectionObserver', MockIntersectionObserver)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('offers publication date when supported and starts with the oldest book', async () => {
    const wrapper = mountView()
    const control = wrapper.getComponent({ name: 'SingleSortControl' })
    expect(control.props('fields')).not.toContain('publishedDate')
    await flushPromises()

    mocks.publicationSortSupported.value = true
    await nextTick()
    expect(control.props('fields')).toContain('publishedDate')

    mocks.loadBooks.mockClear()
    control.vm.$emit('change', 'publishedDate', 'desc')
    await nextTick()
    expect(control.props('field')).toBe('publishedDate')
    expect(control.props('dir')).toBe('asc')
    expect(mocks.loadBooks).toHaveBeenCalledWith({ reset: true, keepPreviousData: true })

    control.vm.$emit('change', 'publishedDate', 'desc')
    await nextTick()
    expect(control.props('dir')).toBe('desc')
    wrapper.unmount()
  })

  it('falls back to series order when publication sorting becomes unavailable', async () => {
    mocks.publicationSortSupported.value = true
    mocks.sort.value = 'publishedDate'
    mocks.order.value = 'desc'
    const wrapper = mountView()
    const control = wrapper.getComponent({ name: 'SingleSortControl' })
    await flushPromises()

    mocks.publicationSortSupported.value = false
    await nextTick()
    expect(control.props('fields')).not.toContain('publishedDate')
    expect(control.props('field')).toBe('seriesIndex')
    expect(control.props('dir')).toBe('asc')
    wrapper.unmount()
  })

  it('renders book grids without depending on global view mode', async () => {
    const wrapper = mountView()
    await nextTick()

    expect(wrapper.find('[data-testid="virtual-book-grid"]').exists()).toBe(true)
    expect(wrapper.findAll('[data-testid="virtual-book-grid"]')).toHaveLength(1)
    expect(wrapper.find('[data-testid="series-books-section-heading"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="series-media-group-books"]').exists()).toBe(true)
  })

  it('falls back to book counts when a server does not return volume counts', async () => {
    mocks.seriesInfo = ref(makeSeriesInfo({ bookCount: 4, expectedBookCount: 7 }))

    const wrapper = mountView()
    await nextTick()

    const bar = wrapper.get('[role="progressbar"]')
    expect(bar.attributes('aria-valuenow')).toBe('4')
    expect(bar.attributes('aria-valuemax')).toBe('7')
    expect(wrapper.text()).toContain('4 volumes')
    const completion = wrapper.getComponent(SeriesCompletionBar)
    expect(completion.props('readCount')).toBe(0)
    expect(completion.props('totalCount')).toBe(4)
    expect(wrapper.text()).toContain('4 of 7')
  })

  it('uses logical volume counts for the header, reading progress, and ownership', async () => {
    mocks.seriesInfo = ref(
      makeSeriesInfo({
        bookCount: 4,
        readCount: 2,
        ownedVolumeCount: 2,
        readVolumeCount: 1,
        expectedBookCount: 7,
      }),
    )

    const wrapper = mountView()
    await nextTick()

    expect(wrapper.text()).toContain('2 volumes')
    const completion = wrapper.getComponent(SeriesCompletionBar)
    expect(completion.props('readCount')).toBe(1)
    expect(completion.props('totalCount')).toBe(2)
    const ownership = wrapper.get('[role="progressbar"]')
    expect(ownership.attributes('aria-valuenow')).toBe('2')
    expect(ownership.attributes('aria-valuemax')).toBe('7')
    expect(wrapper.text()).toContain('2 of 7')
  })

  describe('series units', () => {
    it('keeps the volume count and offers no kind tabs for a series of volumes alone', async () => {
      mocks.seriesInfo = ref(makeSeriesInfo({ bookCount: 3, ownedVolumeCount: 3, unitCounts: { volume: 3, chapter: 0, issue: 0 } }))

      const wrapper = mountView()
      await nextTick()

      expect(wrapper.get('[data-testid="series-unit-count"]').text()).toBe('3 volumes')
      expect(wrapper.find('[role="tablist"]').exists()).toBe(false)
    })

    it('offers no kind tabs to a server without unit counts', async () => {
      mocks.seriesInfo = ref(makeSeriesInfo({ bookCount: 3, ownedVolumeCount: 3 }))

      const wrapper = mountView()
      await nextTick()

      expect(wrapper.find('[role="tablist"]').exists()).toBe(false)
    })

    it('counts both kinds and offers All, Volumes and Chapters tabs', async () => {
      mocks.seriesInfo = ref(makeSeriesInfo({ bookCount: 30, ownedVolumeCount: 10, unitCounts: { volume: 10, chapter: 20, issue: 0 } }))

      const wrapper = mountView()
      await nextTick()

      expect(wrapper.get('[data-testid="series-unit-count"]').text()).toBe('10 volumes · 20 chapters')
      const tabs = wrapper.findAll('[role="tab"]')
      expect(tabs.map((tab) => tab.text().replace(/\s+/g, ' '))).toEqual(['All 30', 'Volumes 10', 'Chapters 20'])
      expect(tabs[0]!.attributes('aria-selected')).toBe('true')
    })

    it('counts read chapters beside read volumes in the reading progress', async () => {
      mocks.seriesInfo = ref(
        makeSeriesInfo({
          bookCount: 6,
          ownedVolumeCount: 3,
          readVolumeCount: 1,
          unitCounts: { volume: 3, chapter: 3, issue: 0 },
          chapterReadCount: 2,
        }),
      )

      const wrapper = mountView()
      await nextTick()

      const completion = wrapper.getComponent(SeriesCompletionBar)
      expect(completion.props('readCount')).toBe(3)
      expect(completion.props('totalCount')).toBe(6)
    })

    it('reads an issue-only ladder once and leaves the volume total out', async () => {
      mocks.seriesInfo = ref(
        makeSeriesInfo({
          bookCount: 3,
          ownedVolumeCount: 3,
          readVolumeCount: 1,
          expectedBookCount: 7,
          unitCounts: { volume: 0, chapter: 0, issue: 3 },
          chapterReadCount: 1,
        }),
      )

      const wrapper = mountView()
      await nextTick()

      const completion = wrapper.getComponent(SeriesCompletionBar)
      expect(completion.props('readCount')).toBe(1)
      expect(completion.props('totalCount')).toBe(3)
      expect(wrapper.find('[role="progressbar"]').exists()).toBe(false)
    })

    it('calls the chapter tab Issues when the series holds more issues', async () => {
      mocks.seriesInfo = ref(makeSeriesInfo({ bookCount: 18, ownedVolumeCount: 2, unitCounts: { volume: 2, chapter: 0, issue: 16 } }))

      const wrapper = mountView()
      await nextTick()

      expect(wrapper.get('[data-testid="series-unit-count"]').text()).toBe('2 volumes · 16 issues')
      expect(wrapper.get('[data-testid="series-unit-tab-chapter"]').text()).toContain('Issues')
    })

    it('reloads the first page for the chosen kind, and every book for All', async () => {
      mocks.seriesInfo = ref(makeSeriesInfo({ bookCount: 30, unitCounts: { volume: 10, chapter: 20, issue: 0 } }))

      const wrapper = mountView()
      await flushPromises()
      mocks.loadBooks.mockClear()

      await wrapper.get('[data-testid="series-unit-tab-chapter"]').trigger('click')
      await flushPromises()

      expect(mocks.unit.value).toBe('chapter')
      expect(mocks.loadBooks).toHaveBeenCalledWith({ reset: true, keepPreviousData: true })
      expect(wrapper.get('[data-testid="series-unit-tab-chapter"]').attributes('aria-selected')).toBe('true')

      mocks.loadBooks.mockClear()
      await wrapper.get('[data-testid="series-unit-tab-all"]').trigger('click')
      await flushPromises()

      expect(mocks.unit.value).toBeNull()
      expect(mocks.loadBooks).toHaveBeenCalledWith({ reset: true, keepPreviousData: true })
    })

    it('names the first volume with its token', async () => {
      mocks.seriesInfo = ref(makeSeriesInfo({ unitCounts: { volume: 10, chapter: 20, issue: 0 } }))
      mocks.fetchSeriesBooks.mockResolvedValueOnce({
        items: [makeBook({ id: 7, title: 'Harbor of Lanterns', seriesIndex: '1', seriesUnit: 'volume' })],
        total: 1,
        page: 0,
        size: 8,
        seriesInfo: makeSeriesInfo(),
      })

      const wrapper = mountView()
      await flushPromises()

      expect(wrapper.text()).toContain('Harbor of Lanterns Vol. 1')
    })

    it('drops the token when the first title already says it', async () => {
      mocks.seriesInfo = ref(makeSeriesInfo({ unitCounts: { volume: 2, chapter: 0, issue: 16 } }))
      mocks.fetchSeriesBooks.mockResolvedValueOnce({
        items: [makeBook({ id: 8, title: 'Vol. 1: Long Shadow', seriesIndex: '1', seriesUnit: 'volume' })],
        total: 1,
        page: 0,
        size: 8,
        seriesInfo: makeSeriesInfo(),
      })

      const wrapper = mountView()
      await flushPromises()

      expect(wrapper.text()).toContain('Vol. 1: Long Shadow')
      expect(wrapper.text()).not.toContain('Long Shadow Vol. 1')
    })

    it('keeps the bare number for an unclassified first book', async () => {
      const wrapper = mountView()
      await flushPromises()

      expect(wrapper.text()).toContain('Series Book #1')
    })
  })

  it('hides the ownership bar when no provider total is known', async () => {
    mocks.seriesInfo = ref(makeSeriesInfo({ bookCount: 4, expectedBookCount: null }))

    const wrapper = mountView()
    await nextTick()

    expect(wrapper.find('[role="progressbar"]').exists()).toBe(false)
  })

  it('shows grouped media sections with labels and counts by default', async () => {
    mocks.items = ref([
      makeBook({ id: 7, files: [{ id: 1, format: 'epub', role: 'primary', sizeBytes: null }] }),
      makeBook({ id: 8, files: [{ id: 2, format: 'pdf', role: 'primary', sizeBytes: null }] }),
      makeBook({ id: 9, files: [{ id: 3, format: 'm4b', role: 'primary', sizeBytes: null }] }),
      makeBook({ id: 10, files: [{ id: 4, format: 'cbz', role: 'primary', sizeBytes: null }] }),
    ])
    mocks.total = ref(4)
    mocks.seriesInfo = ref({ ...makeSeriesInfo(), bookCount: 4 })

    const wrapper = mountView()
    await nextTick()

    const booksGroup = wrapper.get('[data-testid="series-media-group-books"]')
    const audiobooksGroup = wrapper.get('[data-testid="series-media-group-audiobooks"]')
    const comicsGroup = wrapper.get('[data-testid="series-media-group-comics"]')

    expect(wrapper.find('[data-testid="series-books-section-heading"]').exists()).toBe(false)
    expect(booksGroup.text()).toContain('Books')
    expect(booksGroup.text()).toContain('2')
    expect(booksGroup.get('[data-testid="virtual-book-grid"]').attributes('data-book-ids')).toBe('7,8')
    expect(audiobooksGroup.text()).toContain('Audiobooks')
    expect(audiobooksGroup.text()).toContain('1')
    expect(audiobooksGroup.get('[data-testid="virtual-book-grid"]').attributes('data-book-ids')).toBe('9')
    expect(comicsGroup.text()).toContain('Comics')
    expect(comicsGroup.text()).toContain('1')
    expect(comicsGroup.get('[data-testid="virtual-book-grid"]').attributes('data-book-ids')).toBe('10')
  })

  it('shows a mixed ebook and audiobook in both media sections', async () => {
    mocks.items = ref([
      makeBook({
        id: 7,
        files: [
          { id: 1, format: 'epub', role: 'primary', sizeBytes: null },
          { id: 2, format: 'm4b', role: 'content', sizeBytes: null },
        ],
      }),
    ])

    const wrapper = mountView()
    await nextTick()

    const booksGrid = wrapper.get('[data-testid="series-media-group-books"] [data-testid="virtual-book-grid"]')
    const audiobooksGrid = wrapper.get('[data-testid="series-media-group-audiobooks"] [data-testid="virtual-book-grid"]')
    expect(booksGrid.attributes('data-book-ids')).toBe('7')
    expect(booksGrid.attributes('data-media-kind')).toBe('ebook')
    expect(audiobooksGrid.attributes('data-book-ids')).toBe('7')
    expect(audiobooksGrid.attributes('data-media-kind')).toBe('audiobook')
    expect(wrapper.find('[data-testid="series-media-group-comics"]').exists()).toBe(false)
  })

  it('switches between grouped and plain grid rendering', async () => {
    mocks.items = ref([
      makeBook({ id: 7, files: [{ id: 1, format: 'epub', role: 'primary', sizeBytes: null }] }),
      makeBook({ id: 8, files: [{ id: 2, format: 'm4b', role: 'primary', sizeBytes: null }] }),
      makeBook({ id: 9, files: [{ id: 3, format: 'cbz', role: 'primary', sizeBytes: null }] }),
    ])
    mocks.total = ref(3)
    mocks.seriesInfo = ref({ ...makeSeriesInfo(), bookCount: 3 })

    const wrapper = mountView()
    await nextTick()

    expect(wrapper.find('[data-testid="series-books-section-heading"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="series-media-group-books"]').exists()).toBe(true)
    expect(wrapper.findAll('[data-testid="virtual-book-grid"]')).toHaveLength(3)

    await wrapper.get('[data-testid="series-group-by-media-toggle"]').trigger('click')
    await nextTick()

    expect(wrapper.get('[data-testid="series-books-section-heading"]').text()).toBe('Books')
    expect(wrapper.find('[data-testid="series-media-group-books"]').exists()).toBe(false)
    const grids = wrapper.findAll('[data-testid="virtual-book-grid"]')
    expect(grids).toHaveLength(1)
    expect(grids[0]?.attributes('data-book-ids')).toBe('7,8,9')
    expect(localStorage.getItem(GROUP_BY_MEDIA_STORAGE_KEY)).toBe('false')
  })

  it('loads the stored group by media preference', async () => {
    localStorage.setItem(GROUP_BY_MEDIA_STORAGE_KEY, 'false')
    mocks.items = ref([
      makeBook({ id: 7, files: [{ id: 1, format: 'epub', role: 'primary', sizeBytes: null }] }),
      makeBook({ id: 8, files: [{ id: 2, format: 'm4b', role: 'primary', sizeBytes: null }] }),
    ])
    mocks.total = ref(2)
    mocks.seriesInfo = ref({ ...makeSeriesInfo(), bookCount: 2 })

    const wrapper = mountView()
    await nextTick()

    expect(wrapper.get('[data-testid="series-books-section-heading"]').text()).toBe('Books')
    expect(wrapper.find('[data-testid="series-media-group-books"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="series-media-group-audiobooks"]').exists()).toBe(false)
    expect(wrapper.findAll('[data-testid="virtual-book-grid"]')).toHaveLength(1)
  })

  it('opens AddToCollectionSheet with the clicked book id from grid actions', async () => {
    mocks.items = ref([
      makeBook({ id: 7, files: [{ id: 1, format: 'epub', role: 'primary', sizeBytes: null }] }),
      makeBook({ id: 8, files: [{ id: 2, format: 'm4b', role: 'primary', sizeBytes: null }] }),
    ])
    mocks.total = ref(2)
    mocks.seriesInfo = ref({ ...makeSeriesInfo(), bookCount: 2 })

    const wrapper = mountView()
    await nextTick()

    await wrapper.get('[data-testid="grid-add-action-8"]').trigger('click')

    const sheet = wrapper.get('[data-testid="collection-sheet"]')
    expect(sheet.attributes('data-open')).toBe('true')
    expect(sheet.attributes('data-book-ids')).toBe('8')
  })

  it('opens quick-view and closes the collection sheet state', async () => {
    const wrapper = mountView()
    await nextTick()

    await wrapper.get('[data-testid="grid-add-action-7"]').trigger('click')
    await wrapper.get('[data-testid="grid-quick-action-7"]').trigger('click')

    const quickView = wrapper.get('[data-testid="quick-view"]')
    expect(quickView.attributes('data-open')).toBe('true')
    expect(quickView.attributes('data-book-id')).toBe('7')
    const sheet = wrapper.get('[data-testid="collection-sheet"]')
    expect(sheet.attributes('data-open')).toBe('false')
    expect(sheet.attributes('data-book-ids')).toBe('')
  })

  it('clears selected ids when the collection sheet closes', async () => {
    const wrapper = mountView()
    await nextTick()

    await wrapper.get('[data-testid="grid-add-action-7"]').trigger('click')
    await wrapper.get('[data-testid="collection-sheet-close"]').trigger('click')

    const sheet = wrapper.get('[data-testid="collection-sheet"]')
    expect(sheet.attributes('data-open')).toBe('false')
    expect(sheet.attributes('data-book-ids')).toBe('')
  })

  it('scales and centers square lead covers in the series header stack', async () => {
    const lead = makeBook({ id: 7, seriesIndex: '1', hasCover: true })
    mocks.fetchSeriesBooks.mockResolvedValueOnce({
      items: [lead],
      total: 1,
      page: 0,
      size: 8,
      seriesInfo: makeSeriesInfo(),
    })

    const wrapper = mountView()
    await flushPromises()
    await nextTick()

    const artwork = wrapper.getComponent(BookCoverArtworkStub)
    artwork.vm.$emit('load', 1)
    await nextTick()

    const style = wrapper.get('[data-testid="lead-cover-artwork"]').element.parentElement?.getAttribute('style') ?? ''
    expect(style).toContain('scale(1.25)')
    expect(style).toContain('transform-origin: center bottom')
    expect(style).toContain('translateY(-12.5%)')
    expect(style).toContain('aspect-ratio: 1 / 1')
    expect(style).toContain('--lead-cover-hover-translate-y: calc(-12px - 12.5%)')
    expect(style).toContain('--lead-cover-hover-scale: 1.2875')
    expect(wrapper.get('[data-testid="lead-cover-artwork"]').attributes('data-mode')).toBe('natural-bottom')
    expect(wrapper.get('[data-testid="lead-cover-artwork"]').attributes('data-frame-aspect-ratio')).toBe('1/1')

    artwork.vm.$emit('load', 1)
    await nextTick()
    const secondStyle = wrapper.get('[data-testid="lead-cover-artwork"]').element.parentElement?.getAttribute('style') ?? ''
    expect(secondStyle).toBe(style)
  })

  it('requests each lead cover by the version its book card carries, so a changed cover is a new url', async () => {
    mocks.fetchSeriesBooks.mockResolvedValueOnce({
      items: [makeBook({ id: 7, seriesIndex: '1', hasCover: true, coverVersion: 'ebook:v2:-' })],
      total: 1,
      page: 0,
      size: 8,
      seriesInfo: makeSeriesInfo(),
    })

    const wrapper = mountView()
    await flushPromises()
    await nextTick()

    expect(wrapper.get('[data-testid="lead-cover-artwork"]').attributes('src')).toBe('/covers/7?v=ebook:v2:-')
  })

  it('keeps its loaded books when the route moves on and back while the view is kept alive', async () => {
    mountView()
    await flushPromises()
    mocks.loadBooks.mockClear()
    mocks.fetchSeriesBooks.mockClear()

    mocks.route.params.seriesId = ''
    await flushPromises()
    mocks.route.params.seriesId = '99'
    await flushPromises()
    mocks.route.params.seriesId = '42'
    await flushPromises()

    expect(mocks.loadBooks).not.toHaveBeenCalled()
    expect(mocks.fetchSeriesBooks).not.toHaveBeenCalled()
  })

  it('observes the replacement sentinel when the books section remounts', async () => {
    const wrapper = mountView()
    await flushPromises()

    const observer = MockIntersectionObserver.instances[0]!
    const firstSentinel = wrapper.get('[data-testid="series-books-sentinel"]').element
    expect(observer.observe).toHaveBeenLastCalledWith(firstSentinel)

    mocks.seriesInfo.value = null
    await flushPromises()
    expect(observer.unobserve).toHaveBeenCalledWith(firstSentinel)

    mocks.seriesInfo.value = makeSeriesInfo()
    await flushPromises()

    const nextSentinel = wrapper.get('[data-testid="series-books-sentinel"]').element
    expect(nextSentinel).not.toBe(firstSentinel)
    expect(observer.observe).toHaveBeenLastCalledWith(nextSentinel)
  })

  it('loads all books and navigates to edit metadata, preserving the setBookContext when navigating away', async () => {
    const book1 = makeBook({ id: 101 })
    const book2 = makeBook({ id: 102 })

    mocks.items.value = [book1]
    mocks.total.value = 2
    mocks.hasMore.value = true

    mocks.loadBooks.mockImplementation(async (opts?: unknown) => {
      const reset = opts && typeof opts === 'object' && 'reset' in opts ? Boolean((opts as Record<string, unknown>).reset) : false
      if (reset) {
        mocks.items.value = [book1]
        mocks.hasMore.value = true
        return
      }
      mocks.items.value = [book1, book2]
      mocks.hasMore.value = false
    })

    const wrapper = mountView()
    await nextTick()

    const editBtn = wrapper.findAll('button').find((b) => b.text().includes('Edit Metadata'))
    expect(editBtn).toBeDefined()

    mocks.setBookContext.mockClear()
    mocks.loadBooks.mockClear()

    await editBtn!.trigger('click')
    await flushPromises()

    expect(mocks.loadBooks).toHaveBeenCalled()
    expect(mocks.setBookContext).toHaveBeenCalledWith([101, 102], 2)
    expect(mocks.routerPush).toHaveBeenCalledWith({
      name: 'book-detail',
      params: { bookId: 101 },
      query: { tab: 'edit' },
    })

    mocks.setBookContext.mockClear()
    mocks.loadBooks.mockClear()
    mocks.route.params.seriesId = ''
    await nextTick()

    expect(mocks.loadBooks).not.toHaveBeenCalled()
    expect(mocks.setBookContext).not.toHaveBeenCalled()
  })

  it('opens the series editor on the books the user can edit, skipping read-only libraries', async () => {
    mocks.readOnlyLibraryIds.add(1)
    mocks.items.value = [makeBook({ id: 101, libraryId: 1 }), makeBook({ id: 102, libraryId: 2 })]
    mocks.total.value = 2
    mocks.hasMore.value = false

    const wrapper = mountView()
    await nextTick()
    mocks.setBookContext.mockClear()

    const editBtn = wrapper.findAll('button').find((b) => b.text().includes('Edit Metadata'))
    await editBtn!.trigger('click')
    await flushPromises()

    expect(mocks.setBookContext).toHaveBeenCalledWith([102], 1)
    expect(mocks.routerPush).toHaveBeenCalledWith({ name: 'book-detail', params: { bookId: 102 }, query: { tab: 'edit' } })
  })

  describe('a magazine', () => {
    const magazinePage = { name: 'magazine-detail', params: { seriesId: 42 }, query: { libraryId: '3', from: '/library/3' } }

    it('moves on to its own page in place, with the query it came with, and shows none of this one', async () => {
      mocks.seriesInfo.value = null
      mocks.route.query = { libraryId: '3', from: '/library/3' }
      const wrapper = mountView()
      await flushPromises()
      expect(mocks.routerReplace).not.toHaveBeenCalled()
      mocks.setBookContext.mockClear()

      mocks.seriesInfo.value = makeSeriesInfo({ kind: 'periodical' })
      mocks.items.value = [makeBook({ id: 8 })]
      await flushPromises()

      expect(mocks.routerReplace).toHaveBeenCalledExactlyOnceWith(magazinePage)
      expect(mocks.routerPush).not.toHaveBeenCalled()
      expect(wrapper.find('h1').exists()).toBe(false)
      expect(wrapper.find('[data-testid="virtual-book-grid"]').exists()).toBe(false)
      expect(mocks.setBookContext).not.toHaveBeenCalled()
    })

    it('asks again when a kept page is opened once more, and stays if the magazine became a book series', async () => {
      mocks.seriesInfo.value = null
      const shown = ref(true)
      const Host = defineComponent({
        components: { SeriesDetailView },
        setup: () => ({ shown }),
        template: '<KeepAlive><SeriesDetailView v-if="shown" /></KeepAlive>',
      })
      mount(Host, { global: { stubs: { VirtualBookGrid: VirtualBookGridStub, SeriesBookDialogs: true, EntityNotFound: true } } })
      await flushPromises()
      mocks.seriesInfo.value = makeSeriesInfo({ kind: 'periodical' })
      await flushPromises()
      expect(mocks.routerReplace).toHaveBeenCalledTimes(1)

      shown.value = false
      await flushPromises()
      mocks.loadBooks.mockClear()
      shown.value = true
      await flushPromises()
      expect(mocks.loadBooks).toHaveBeenCalledWith({ reset: true })
      mocks.seriesInfo.value = makeSeriesInfo({ kind: 'books' })
      await flushPromises()
      expect(mocks.routerReplace).toHaveBeenCalledTimes(1)
    })

    it('keeps a series here when the server does not name its kind', async () => {
      mocks.seriesInfo.value = null
      const wrapper = mountView()
      await flushPromises()
      mocks.seriesInfo.value = makeSeriesInfo()
      await flushPromises()
      expect(mocks.routerReplace).not.toHaveBeenCalled()
      expect(wrapper.get('h1').text()).toBe('The Series')
    })
  })
})
