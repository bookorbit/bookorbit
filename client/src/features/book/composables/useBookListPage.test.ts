import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, ref, shallowRef } from 'vue'
import { mount } from '@vue/test-utils'
import type { BookCard, GroupRule, SortSpec } from '@bookorbit/types'
import { i18n } from '@/i18n'
import { SHARED_VIEW_SCOPE } from '@/lib/view-scope'
import { useBookListPage, type BookListPage, type BookListPageOptions } from './useBookListPage'

const mocks = vi.hoisted(() => ({
  windowOptions: null as null | Record<string, unknown>,
  reset: vi.fn<() => void>(),
  refreshBuckets: vi.fn<() => void>(),
  linkSync: null as null | { refresh: () => void },
  handleBookAction: vi.fn<(book: BookCard, action: string) => void>(),
  setPreference: vi.fn<(ctx: unknown, value: boolean | null) => Promise<void>>(),
  getEffectivePreference: vi.fn<(ctx: unknown) => boolean>(),
}))

vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn<(...args: unknown[]) => void>() }), useRoute: () => ({ params: {}, query: {} }) }))

vi.mock('@/features/book/composables/useCawpileSetting', () => ({
  useCawpileSetting: () => ({ enabled: { value: false } }),
}))

vi.mock('./useBookViewWindow', async () => {
  const { computed, ref } = await import('vue')
  return {
    useBookViewWindow: (options: Record<string, unknown>) => {
      mocks.windowOptions = options
      const books = ref<BookCard[]>([])
      return {
        booksProxy: books,
        slots: books,
        total: ref(0),
        bookTotal: ref(5),
        workTotal: ref(3),
        loading: ref(false),
        initialized: ref(true),
        error: ref<string | null>(null),
        filter: ref<GroupRule | undefined>(undefined),
        sort: ref<SortSpec[]>([{ field: 'title', dir: 'asc' }]),
        randomSortActive: computed(() => false),
        reshuffle: vi.fn<(...args: unknown[]) => void>(),
        reset: mocks.reset,
        contiguousPrefix: books,
        hasMorePrefix: ref(false),
        loadMorePrefix: vi.fn<(...args: unknown[]) => void>(),
        handleRange: vi.fn<(...args: unknown[]) => void>(),
        handleFirstVisibleIndex: vi.fn<(...args: unknown[]) => void>(),
        registerScroller: vi.fn<(...args: unknown[]) => void>(),
        handleJump: vi.fn<(...args: unknown[]) => void>(),
        buckets: ref([]),
        bucketKind: ref('letter'),
        primarySortField: ref('title'),
        temporalGranularity: ref(null),
        railCapacity: ref(20),
        refreshBuckets: mocks.refreshBuckets,
        railVisible: ref(false),
        activeBucketKey: ref(null),
        letterTemplate: ref([]),
        railGutterReserved: ref(false),
        releaseRailGutter: vi.fn<(...args: unknown[]) => void>(),
      }
    },
  }
})

vi.mock('./useBookTableShell', async () => {
  const { computed, ref } = await import('vue')
  return {
    useBookTableShell: ({ selectionMode }: { selectionMode: { value: boolean } }) => {
      const selectedIds = ref(new Set<number>())
      return {
        tableRef: ref(null),
        selectedIds,
        selectedCount: computed(() => selectedIds.value.size),
        selectionMode,
        selectAll: vi.fn<(...args: unknown[]) => void>(),
        deselectAll: vi.fn<(...args: unknown[]) => void>(),
        exitSelectionMode: vi.fn<(...args: unknown[]) => void>(),
        handleImportPresetBackup: vi.fn<(...args: unknown[]) => void>(),
        bulkEditOpen: ref(false),
        quickViewBookId: ref<number | null>(null),
        quickViewOpen: ref(false),
        addToCollectionOpen: ref(false),
        sendBookOpen: ref(false),
        handleBookAction: mocks.handleBookAction,
      }
    },
  }
})

vi.mock('./useSeriesCollapsePreference', async () => {
  const { ref } = await import('vue')
  return {
    useSeriesCollapsePreference: () => ({
      getEffectivePreference: mocks.getEffectivePreference,
      setPreference: mocks.setPreference,
      prefs: ref({}),
    }),
  }
})

vi.mock('./useBookViewContext', () => ({ useBookViewContext: vi.fn<(...args: unknown[]) => void>() }))
vi.mock('./useScrollRestoreOnActivate', () => ({ useScrollRestoreOnActivate: vi.fn<(...args: unknown[]) => void>() }))
vi.mock('./useBookProgressRefresh', () => ({ useBookProgressRefresh: vi.fn<(...args: unknown[]) => void>() }))
vi.mock('./useBookLinkSync', () => ({
  useBookLinkSync: (options: { refresh: () => void }) => {
    mocks.linkSync = options
    return { scheduleRefresh: vi.fn<(...args: unknown[]) => void>() }
  },
}))
vi.mock('./useBookMergeSync', () => ({ useBookMergeSync: () => ({ applyMerged: vi.fn<(...args: unknown[]) => void>() }) }))
vi.mock('./useBulkEditMetadata', async () => {
  const { ref } = await import('vue')
  return { useBulkEditMetadata: () => ({ submit: vi.fn<(...args: unknown[]) => void>(), submitting: ref(false), selectedCount: ref(0) }) }
})
vi.mock('@/features/auth/composables/usePermissions', async () => {
  const { ref } = await import('vue')
  return { usePermissions: () => ({ hasPermission: () => true, isDemoRestrictedAccount: ref(false) }) }
})
vi.mock('@/composables/useInfiniteScrollSentinel', async () => {
  const { ref } = await import('vue')
  return { useInfiniteScrollSentinel: () => ({ sentinel: ref(null) }) }
})

function mountSharedPage() {
  let page!: BookListPage
  const Host = defineComponent({
    setup() {
      page = useBookListPage({
        viewType: 'statistics',
        scopeId: shallowRef<typeof SHARED_VIEW_SCOPE>(SHARED_VIEW_SCOPE),
        listEndpoint: () => '/api/v1/statistics/books/query?lens=missing%3Apages',
        bucketsEndpoint: () => '/api/v1/statistics/books/jump-buckets?lens=missing%3Apages',
        listing: () => ({ kind: 'statistics', lens: 'missing:pages' }),
        collapseScope: () => ({ statisticsPages: true }),
        backupFilePrefix: 'statistics',
      })
      return () => h('div')
    },
  })
  mount(Host, { global: { plugins: [i18n] } })
  return page
}

function mountPage(overrides: Partial<BookListPageOptions> = {}) {
  let page!: BookListPage
  const Host = defineComponent({
    setup() {
      page = useBookListPage({
        viewType: 'genre',
        scopeId: shallowRef(31),
        listEndpoint: (id) => `/api/v1/genres/${id}/books/query`,
        bucketsEndpoint: (id) => `/api/v1/genres/${id}/books/jump-buckets`,
        listing: (id) => ({ kind: 'genre', id }),
        collapseScope: () => ({ taxonomyPages: true }),
        backupFilePrefix: 'genre',
        ...overrides,
      })
      return () => h('div')
    },
  })
  mount(Host, { global: { plugins: [i18n] } })
  return page
}

describe('useBookListPage', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.clearAllMocks()
    mocks.getEffectivePreference.mockReturnValue(false)
    i18n.global.locale.value = 'en'
  })

  it('hands the endpoints and the gate to the book window', () => {
    const enabled = ref(false)
    mountPage({ enabled })

    expect((mocks.windowOptions!.listEndpoint as (id: number) => string)(31)).toBe('/api/v1/genres/31/books/query')
    expect((mocks.windowOptions!.bucketsEndpoint as (id: number) => string)(31)).toBe('/api/v1/genres/31/books/jump-buckets')
    expect(mocks.windowOptions!.enabled).toBe(enabled)
    expect(mocks.windowOptions!.collapseLinked).toBe(true)
  })

  it('reads and writes series collapse through the host scope', async () => {
    mocks.getEffectivePreference.mockReturnValue(true)
    const page = mountPage()

    expect(mocks.getEffectivePreference).toHaveBeenCalledWith({ taxonomyPages: true })
    expect(page.effectiveCollapseEnabled).toBe(true)

    await page.handleCollapseSeriesUpdate(false)

    expect(mocks.setPreference).toHaveBeenCalledWith({ taxonomyPages: true }, false)
    expect(page.effectiveCollapseEnabled).toBe(false)
  })

  it('counts the entity with linked editions as one until a search narrows it', () => {
    const page = mountPage()
    const texts = (entity: Parameters<typeof page.countFacts>[0]) => page.countFacts(entity).map((fact) => fact.text)

    expect(texts({ bookCount: 12, workCount: 9 })).toEqual(['9 books', '12 editions'])
    expect(texts({ bookCount: 12, workCount: 12 })).toEqual(['12 books'])
    expect(texts(undefined)).toEqual([])
    expect(page.filterMatchCount).toBe(3)

    page.setFilter({ type: 'group', join: 'AND', rules: [{ type: 'rule', field: 'title', operator: 'contains', value: 'x' }] } as GroupRule)

    expect(texts({ bookCount: 12, workCount: 9 })).toEqual(['3 of 9 books'])
  })

  it('re-reads the totals with the listing when editions are linked or unlinked', () => {
    const refreshTotals = vi.fn<() => void>()
    mountPage({ refreshTotals })

    mocks.linkSync!.refresh()

    expect(mocks.reset).toHaveBeenCalledOnce()
    expect(mocks.refreshBuckets).toHaveBeenCalledOnce()
    expect(refreshTotals).toHaveBeenCalledOnce()
  })

  it('remembers a sort chosen through the setter under the view type', () => {
    const page = mountPage()

    page.setSortModel([{ field: 'addedAt', dir: 'desc' }])

    expect(page.tableSort).toEqual([{ field: 'addedAt', dir: 'desc' }])
    expect(JSON.parse(localStorage.getItem('bookorbit:sort:genre:31')!)).toEqual([{ field: 'addedAt', dir: 'desc' }])
  })

  it('remembers a page with no entity id once for every visit, not under a made-up id', async () => {
    mocks.getEffectivePreference.mockReturnValue(true)
    const page = mountSharedPage()

    expect(page.scopeId).toBe('shared')
    expect((mocks.windowOptions!.listEndpoint as (id: string) => string)('shared')).toBe('/api/v1/statistics/books/query?lens=missing%3Apages')
    expect(mocks.getEffectivePreference).toHaveBeenCalledWith({ statisticsPages: true })

    page.setSortModel([{ field: 'addedAt', dir: 'desc' }])
    expect(JSON.parse(localStorage.getItem('bookorbit:sort:statistics:shared')!)).toEqual([{ field: 'addedAt', dir: 'desc' }])

    await page.handleCollapseSeriesUpdate(false)
    expect(mocks.setPreference).toHaveBeenCalledWith({ statisticsPages: true }, false)
  })

  it('clears search and filters for a different entity', () => {
    const page = mountPage()
    page.setSearchQuery('dune')
    page.setFilter({ type: 'group', join: 'AND', rules: [] } as GroupRule)

    page.resetNarrowing()

    expect(page.searchQuery).toBe('')
    expect(page.filter).toBeUndefined()
  })

  it('routes a quick view action to the book it shows', () => {
    const page = mountPage()

    page.handleQuickViewAction('delete')
    expect(mocks.handleBookAction).not.toHaveBeenCalled()

    page.quickViewBookId = 8
    page.handleQuickViewAction('delete')
    expect(mocks.handleBookAction).toHaveBeenCalledWith({ id: 8 }, 'delete')
  })

  it('reloads both the window and the jump rail', () => {
    const page = mountPage()

    page.reload()

    expect(mocks.reset).toHaveBeenCalledOnce()
    expect(mocks.refreshBuckets).toHaveBeenCalledOnce()
  })

  it('exports its own books, narrowed and ordered as shown', () => {
    const scopeId = shallowRef(31)
    const page = mountPage({ scopeId })
    const filter = { type: 'group', join: 'AND', rules: [{ type: 'rule', field: 'title', operator: 'contains', value: 'x' }] } as GroupRule

    expect(page.listing).toEqual({ kind: 'genre', id: 31 })
    expect(page.metadataExportQuery).toEqual({ filter: undefined, q: undefined, sort: [{ field: 'title', dir: 'asc' }] })

    page.setFilter(filter)
    page.setSortModel([{ field: 'addedAt', dir: 'desc' }])
    scopeId.value = 32

    expect(page.listing).toEqual({ kind: 'genre', id: 32 })
    expect(page.metadataExportQuery).toEqual({ filter, q: undefined, sort: [{ field: 'addedAt', dir: 'desc' }] })
  })

  it('offers no export of everything while the page has no books to name', () => {
    const page = mountPage({ listing: () => null })

    expect(page.listing).toBeUndefined()
    expect(page.metadataExportQuery).toBeUndefined()
  })

  it('opens and closes its sheets through setters', () => {
    const page = mountPage()

    page.openSendBook()
    page.openAddToCollection()
    page.setMetadataExportOpen(true)
    expect([page.sendBookOpen, page.addToCollectionOpen, page.metadataExportOpen]).toEqual([true, true, true])

    page.setSendBookOpen(false)
    page.setAddToCollectionOpen(false)
    page.setMetadataExportOpen(false)
    expect([page.sendBookOpen, page.addToCollectionOpen, page.metadataExportOpen]).toEqual([false, false, false])
  })
})
