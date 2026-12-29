import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reactive } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import type { BookListPageOptions } from '@/features/book/composables/useBookListPage'
import type { ViewScopeId } from '@/lib/view-scope'

const mocks = vi.hoisted(() => ({
  api: vi.fn<(url: string, options?: RequestInit) => Promise<Response>>(),
  options: null as null | BookListPageOptions<ViewScopeId>,
  reload: vi.fn<() => void>(),
}))

vi.mock('@/lib/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/lib/api')>()), api: mocks.api }))

vi.mock('@/features/book/composables/useBookListPage', async () => {
  const { useBookCountFacts } = await import('@/components/browse-header/useBookCountFacts')
  return {
    useBookListPage: (options: BookListPageOptions<ViewScopeId>) => {
      mocks.options = options
      const { bookCountFacts } = useBookCountFacts()
      return reactive({
        countFacts: (entity: { bookCount: number; workCount: number }) => bookCountFacts(entity),
        booksError: null,
        booksInitialized: true,
        loading: false,
        books: [{ id: 1 }],
        isNarrowed: false,
        effectiveViewMode: 'grid',
        mainEl: null,
        bindMain: () => undefined,
        canExport: false,
        reload: mocks.reload,
        resetBooks: () => undefined,
        openMetadataExport: () => undefined,
      })
    },
  }
})

import { i18n } from '@/i18n'
import { resetLibraries } from '@/features/library/composables/useLibraries'
import { clearLibraryStatsCache } from '../../../library/composables/useLibraryStatsQuery'
import StatisticsBooksView from '../StatisticsBooksView.vue'

enableAutoUnmount(afterEach)

const Empty = { template: '<div />' }

function makeRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/statistics', name: 'statistics', component: Empty },
      { path: '/statistics/books', name: 'statistics-books', component: Empty },
    ],
  })
}

const stubs = {
  BookListDialogs: true,
  BookListContent: true,
  PageMenuButton: true,
  BookListToolbar: { template: '<div data-testid="toolbar"><slot name="extras" /></div>' },
  BrowseInlineGroup: { props: ['label', 'value', 'hideOnPhone'], template: '<div role="group" :aria-label="label"><slot /></div>' },
}

async function mountAt(path: string) {
  const router = makeRouter()
  await router.push(path)
  const wrapper = mount(StatisticsBooksView, { global: { plugins: [router, i18n], stubs } })
  await flushPromises()
  return { wrapper, router }
}

function respond(handler: (url: string, options?: RequestInit) => unknown) {
  mocks.api.mockImplementation(async (url, options) => Response.json(handler(url, options)))
}

describe('StatisticsBooksView', () => {
  beforeEach(() => {
    i18n.global.locale.value = 'en'
    mocks.api.mockReset()
    mocks.options = null
    mocks.reload.mockReset()
    resetLibraries()
    clearLibraryStatsCache()
  })

  it('lists the lens on the shared shell with a header for the group it names', async () => {
    respond((url) => {
      if (url === '/api/v1/libraries')
        return [
          { id: 1, name: 'Novels' },
          { id: 2, name: 'Comics' },
        ]
      if (url.startsWith('/api/v1/statistics/books/query')) return { items: [{ id: 5 }], total: 209, page: 0, size: 1 }
      return {}
    })

    const { wrapper } = await mountAt('/statistics/books?lens=missing:pages&libraryIds=2,1')

    const options = mocks.options!
    expect(options.viewType).toBe('statistics')
    expect(options.scopeId.value).toBe('shared')
    expect(options.enabled?.value).toBe(true)
    expect(options.collapseScope('shared')).toEqual({ statisticsPages: true })
    expect(options.listEndpoint('shared')).toBe('/api/v1/statistics/books/query?lens=missing%3Apages&libraryIds=1&libraryIds=2')
    expect(options.bucketsEndpoint('shared')).toBe('/api/v1/statistics/books/jump-buckets?lens=missing%3Apages&libraryIds=1&libraryIds=2')

    const row = wrapper.get('[data-testid="page-title-row"]')
    expect(row.get('h1').text()).toBe('Missing a page count')
    expect(row.text()).toContain('Library Stats')
    expect(row.text()).toContain('209 books')
    expect(wrapper.get('[data-testid="lens-libraries"]').text()).toBe('All libraries')

    const back = wrapper.get('a[aria-label="Back to Library Stats"]')
    expect(back.attributes('href')).toBe('/statistics?tab=library')
    expect(wrapper.get('[role="group"][aria-label="From statistics"]').text().replace(/\s+/g, ' ')).toBe('Page Count is missing')

    const summary = mocks.api.mock.calls.find(([url]) => url.startsWith('/api/v1/statistics/books/query'))!
    expect(JSON.parse(String(summary[1]?.body))).toEqual({ sort: [], pagination: { page: 0, size: 1 } })
  })

  it('names a narrator from the narrators card for the same libraries', async () => {
    respond((url) => {
      if (url === '/api/v1/libraries') return [{ id: 3, name: 'Audiobooks' }]
      if (url.startsWith('/api/v1/statistics/books/query')) return { items: [{ id: 5 }], total: 4, page: 0, size: 1 }
      if (url === '/api/v1/statistics/library-narrators?libraryIds=3')
        return { libraryIds: [3], narrators: [{ id: 9, name: 'Jim Dale', books: 4, seconds: 1 }] }
      return {}
    })

    const { wrapper } = await mountAt('/statistics/books?lens=narrator:9&libraryIds=3')

    expect(wrapper.get('h1').text()).toBe('Narrated by Jim Dale')
    expect(wrapper.get('[data-testid="lens-libraries"]').text()).toBe('All libraries')
  })

  it('shows a way back to Library Stats for an address that names no group, and asks for nothing', async () => {
    respond(() => ({}))

    const { wrapper } = await mountAt('/statistics/books?lens=missing:rating&libraryIds=1')

    expect(mocks.options!.enabled?.value).toBe(false)
    expect(wrapper.get('h2').text()).toBe('This link does not open any books')
    const link = wrapper.findAll('a').find((anchor) => anchor.text().includes('Open Library Stats'))
    expect(link?.attributes('href')).toBe('/statistics?tab=library')
    expect(mocks.api.mock.calls.some(([url]) => url.startsWith('/api/v1/statistics/books'))).toBe(false)
  })

  it('refuses a mangled library list rather than widening it', async () => {
    respond(() => ({}))

    const { wrapper } = await mountAt('/statistics/books?lens=missing:pages&libraryIds=1,x')

    expect(wrapper.find('h2').text()).toBe('This link does not open any books')
  })
})
