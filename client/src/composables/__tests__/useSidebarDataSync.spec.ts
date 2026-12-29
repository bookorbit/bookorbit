import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, ref } from 'vue'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'

const asyncFn = () => vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
const mocks = vi.hoisted(() => ({
  booksChanged: new Set<() => void>(),
  uploadCompleted: new Set<(event: { uploadedCount: number }) => void>(),
  scopesLoaded: false,
  browseCounts: null as object | null,
}))
const refreshLibraries = asyncFn()
const refreshSmartScopeCounts = asyncFn()
const refreshBrowseCounts = asyncFn()

vi.mock('@/features/book/composables/useBookEvents', () => ({
  useBookEvents: () => ({
    onBooksChanged: (cb: () => void) => {
      mocks.booksChanged.add(cb)
      return () => mocks.booksChanged.delete(cb)
    },
  }),
}))
vi.mock('@/features/library/composables/useLibraryUploadEvents', () => ({
  useLibraryUploadEvents: () => ({
    onLibraryUploadCompleted: (cb: (event: { uploadedCount: number }) => void) => {
      mocks.uploadCompleted.add(cb)
      return () => mocks.uploadCompleted.delete(cb)
    },
  }),
}))
vi.mock('@/features/library/composables/useLibraries', () => ({
  useLibraries: () => ({ libraries: ref([]), fetchLibraries: asyncFn(), refreshLibraries }),
}))
vi.mock('@/features/smart-scope/composables/useSmartScopes', () => ({
  useSmartScopes: () => ({ loaded: ref(mocks.scopesLoaded), fetchSmartScopes: asyncFn(), refreshSmartScopeCounts }),
}))
vi.mock('@/composables/useBrowseCounts', () => ({
  useBrowseCounts: () => ({ counts: ref(mocks.browseCounts), fetchCounts: asyncFn(), refreshCounts: refreshBrowseCounts }),
}))
vi.mock('@/composables/useEditionCountsRefresh', () => ({ useEditionCountsRefresh: () => undefined }))
vi.mock('@/composables/useSidebarLibraryActivity', () => ({ useSidebarLibraryActivity: () => ({ subscribe: () => undefined }) }))
vi.mock('@/features/auth/composables/usePermissions', () => ({ usePermissions: () => ({ hasPermission: () => false }) }))
vi.mock('@/features/book-dock/composables/useBookDockSummary', () => ({ useBookDockSummary: () => ({}) }))
vi.mock('@/features/book-requests/composables/useBookRequestProgress', () => ({ useBookRequestProgress: () => null }))
vi.mock('@/features/book-requests/composables/useBookRequestSummary', () => ({ useBookRequestSummary: () => ({ summary: ref(null) }) }))
vi.mock('@/features/book-requests/composables/useBookRequestVisibility', () => ({
  useBookRequestVisibility: () => ({ showBookRequests: ref(false) }),
}))
vi.mock('@/features/collection/composables/useCollections', () => ({ useCollections: () => ({ fetchCollections: asyncFn() }) }))
vi.mock('@/features/library/composables/useLibraryMergeRefresh', () => ({ useLibraryMergeRefresh: () => undefined }))
vi.mock('@/features/library/composables/useLibraryScanRefresh', () => ({ useLibraryScanRefresh: () => undefined }))
vi.mock('@/features/scanner/composables/useScanProgress', () => ({ openScanSocket: () => undefined }))
vi.mock('@/features/settings/composables/useAppInfo', () => ({ useAppInfo: () => ({ loadAppInfo: asyncFn() }) }))

const { useSidebarDataSync } = await import('../useSidebarDataSync')

let wrapper: VueWrapper

async function mountSidebar() {
  wrapper = mount(
    defineComponent({
      setup() {
        useSidebarDataSync()
        return () => h('div')
      },
    }),
  )
  await flushPromises()
  await vi.advanceTimersByTimeAsync(0)
}

describe('useSidebarDataSync', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    mocks.scopesLoaded = false
    mocks.browseCounts = null
    refreshLibraries.mockClear()
    refreshSmartScopeCounts.mockClear()
    refreshBrowseCounts.mockClear()
  })

  afterEach(() => {
    wrapper.unmount()
    vi.useRealTimers()
  })

  it('counts the smart scopes and the Browse badges again when books change', async () => {
    await mountSidebar()
    expect(refreshSmartScopeCounts).not.toHaveBeenCalled()
    expect(refreshBrowseCounts).not.toHaveBeenCalled()

    for (const listener of mocks.booksChanged) listener()
    await vi.advanceTimersByTimeAsync(0)

    expect(refreshSmartScopeCounts).toHaveBeenCalledOnce()
    expect(refreshBrowseCounts).toHaveBeenCalledOnce()
  })

  it('counts both again when the shell comes back with counts it loaded earlier', async () => {
    mocks.scopesLoaded = true
    mocks.browseCounts = { authors: 1 }
    await mountSidebar()

    expect(refreshSmartScopeCounts).toHaveBeenCalledOnce()
    expect(refreshBrowseCounts).toHaveBeenCalledOnce()
  })

  it('reads the library list again after an upload that added something', async () => {
    await mountSidebar()

    for (const listener of mocks.uploadCompleted) listener({ uploadedCount: 0 })
    expect(refreshLibraries).not.toHaveBeenCalled()

    for (const listener of mocks.uploadCompleted) listener({ uploadedCount: 2 })
    expect(refreshLibraries).toHaveBeenCalledOnce()
  })
})
