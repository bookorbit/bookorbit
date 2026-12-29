import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { createPinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import type {
  LibraryStatsHealthResponse,
  LibraryStatsLanguagesResponse,
  LibraryStatsReadResponse,
  LibraryStatsStorageResponse,
} from '@bookorbit/types'

vi.mock('@/lib/api', () => ({ api: vi.fn<(url: string) => Promise<Response>>() }))

vi.mock('../../../composables/useStatisticsConfig', () => ({
  useStatisticsConfig: () => ({ filters: ref({ libraryIds: [], booksOverTimeGranularity: 'monthly', booksOverTimeRange: 'last-year' }) }),
}))

vi.mock('vue-echarts', async () => {
  const { defineComponent, h } = await import('vue')
  return { default: defineComponent({ name: 'VChart', props: ['option'], setup: () => () => h('div', { class: 'vchart' }) }) }
})

import { api } from '@/lib/api'
import { i18n } from '@/i18n'
import { clearLibraryStatsCache } from '../../composables/useLibraryStatsQuery'
import LanguagesCard from '../LanguagesCard.vue'
import MetadataHealthCard from '../MetadataHealthCard.vue'
import ReadSoFarCard from '../ReadSoFarCard.vue'
import StorageCard from '../StorageCard.vue'

const mockedApi = vi.mocked(api)

const LANGUAGES: LibraryStatsLanguagesResponse = {
  libraryIds: [1, 2],
  totalBooks: 512,
  languages: [
    { key: 'en', spelling: null, books: 495 },
    { key: 'nl', spelling: null, books: 3 },
    { key: 'raw:klingon', spelling: 'Klingon', books: 2 },
  ],
  languageTotal: 3,
  noLanguageCount: 12,
  spellingCount: 10,
}

const READ: LibraryStatsReadResponse = {
  libraryIds: [1, 2],
  counts: { finished: 52, reading: 192, paused: 1, notStarted: 267, total: 512 },
  libraries: [
    { libraryId: 1, name: 'Novels', finished: 41, reading: 180, paused: 1, notStarted: 250, total: 472 },
    { libraryId: 2, name: 'Comics', finished: 11, reading: 12, paused: 0, notStarted: 17, total: 40 },
  ],
  moreLibraries: 0,
}

const missing = { cover: 0, authors: 2, description: 29, genres: 126, publisher: 28, year: 27, language: 11, isbn: 145, pages: 209 }
const HEALTH: LibraryStatsHealthResponse = {
  libraryIds: [1, 2],
  totalBooks: 512,
  medianScore: 81,
  unscoredCount: 0,
  grades: [
    { grade: 'excellent', low: 90, high: 100, books: 33 },
    { grade: 'great', low: 80, high: 89, books: 237 },
    { grade: 'good', low: 60, high: 79, books: 230 },
    { grade: 'fair', low: 40, high: 59, books: 10 },
    { grade: 'poor', low: 0, high: 39, books: 2 },
  ],
  freshness: { never: 488, recent: 24, stale: 0 },
  missing,
  libraries: [
    { libraryId: 1, name: 'Novels', totalBooks: 472, missing: { ...missing, pages: 200 } },
    { libraryId: 2, name: 'Comics', totalBooks: 40, missing: { ...missing, pages: 9, isbn: 0 } },
  ],
  moreLibraries: 0,
  filesMissing: 0,
}

const big = { title: 'scan_0043', authors: [], format: 'pdf', bytes: 40, hasCover: false, coverVersion: null }
const STORAGE: LibraryStatsStorageResponse = {
  libraryIds: [1, 2],
  totalBytes: 120,
  formats: [{ format: 'pdf', bytes: 120, topBooks: [], restBytes: 120 }],
  otherBytes: 0,
  biggest: [
    {
      ...big,
      bookId: 1,
      seriesName: 'Amazing Stories',
      issue: { date: '1928-07-01', precision: 'month', endDate: null, number: '4', numberEnd: null, volume: null, label: null, special: false },
    },
    { ...big, bookId: 2, authors: ['Frank Herbert'] },
    { ...big, bookId: 3 },
  ],
}

const RESPONSES: Record<string, unknown> = {
  '/api/v1/statistics/library-storage': STORAGE,
  '/api/v1/statistics/library-languages': LANGUAGES,
  '/api/v1/statistics/library-read': READ,
  '/api/v1/statistics/library-health': HEALTH,
}

function makeRouter() {
  const page = { template: '<div />' }
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/statistics', name: 'statistics', component: page },
      { path: '/statistics/books', name: 'statistics-books', component: page },
      { path: '/book/:bookId', name: 'book-detail', component: page },
    ],
  })
}

async function mountCard(component: unknown, responses: Record<string, unknown> = RESPONSES) {
  mockedApi.mockImplementation(async (url) => {
    const body = responses[String(url).split('?')[0]!]
    return body ? new Response(JSON.stringify(body), { status: 200 }) : new Response('{}', { status: 404 })
  })
  const router = makeRouter()
  await router.push('/statistics')
  await router.isReady()
  const wrapper = mount(component as never, { global: { plugins: [router, createPinia()] } })
  await flushPromises()
  return wrapper
}

function lensOf(href: string | undefined): { lens: string | null; libraryIds: string | null } {
  const params = new URL(href ?? '', 'http://x').searchParams
  return { lens: params.get('lens'), libraryIds: params.get('libraryIds') }
}

describe('Library Stats cards', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    clearLibraryStatsCache()
    i18n.global.locale.value = 'en'
  })

  afterEach(() => {
    clearLibraryStatsCache()
  })

  it('shares one request between cards that read the same route', async () => {
    mockedApi.mockImplementation(async () => new Response(JSON.stringify(LANGUAGES), { status: 200 }))
    const router = makeRouter()
    await router.push('/statistics')
    const first = mount(LanguagesCard, { global: { plugins: [router, createPinia()] } })
    const second = mount(LanguagesCard, { global: { plugins: [router, createPinia()] } })
    await flushPromises()

    expect(mockedApi).toHaveBeenCalledTimes(1)
    expect(mockedApi).toHaveBeenCalledWith('/api/v1/statistics/library-languages')
    first.unmount()
    second.unmount()
  })

  it('names languages in the reader language and opens each one with the libraries it counted', async () => {
    const wrapper = await mountCard(LanguagesCard)
    const rows = wrapper.findAll('li a')

    expect(rows.map((row) => row.find('.truncate').text())).toEqual(['English', 'Dutch', 'Klingon'])
    expect(rows.map((row) => lensOf(row.attributes('href')))).toEqual([
      { lens: 'language:en', libraryIds: '1,2' },
      { lens: 'language:nl', libraryIds: '1,2' },
      { lens: 'language:raw%3Aklingon', libraryIds: '1,2' },
    ])
    const none = wrapper.findAll('a').find((link) => lensOf(link.attributes('href')).lens === 'language:none')
    expect(none?.text()).toContain('12')
  })

  it('draws a hundred squares and links every reading group and every library', async () => {
    const wrapper = await mountCard(ReadSoFarCard)

    expect(wrapper.findAll('.grid-cols-\\[repeat\\(20\\,minmax\\(0\\,1fr\\)\\)\\] > i')).toHaveLength(100)
    const lenses = wrapper.findAll('a').map((link) => lensOf(link.attributes('href')))
    expect(lenses).toEqual(
      expect.arrayContaining([
        { lens: 'read:finished', libraryIds: '1,2' },
        { lens: 'read:reading', libraryIds: '1,2' },
        { lens: 'read:paused', libraryIds: '1,2' },
        { lens: 'read:not-started', libraryIds: '1,2' },
        { lens: 'read:finished', libraryIds: '1' },
        { lens: 'read:finished', libraryIds: '2' },
      ]),
    )
    expect(wrapper.find('a[aria-label^="Comics"]').attributes('aria-label')).toBe('Comics: 11 of 40 books finished')
  })

  it('credits a big book to its authors, or to which issue of its magazine it is', async () => {
    const wrapper = await mountCard(StorageCard)
    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Biggest 3')!
      .trigger('click')

    const credits = wrapper.findAll('li a').map((row) => row.findAll('.truncate')[1]!.text())
    expect(credits).toEqual(['Amazing Stories · July 1928', 'Frank Herbert', 'Unknown author'])
  })

  it('links every missing detail to its books and marks a detail every book has', async () => {
    const wrapper = await mountCard(MetadataHealthCard)
    const lenses = wrapper.findAll('a').map((link) => lensOf(link.attributes('href')).lens)

    expect(lenses).toEqual(expect.arrayContaining(['missing:pages', 'missing:isbn', 'score:90-100', 'score:0-39', 'fetched:never', 'fetched:recent']))
    expect(lenses).not.toContain('missing:cover')
    expect(lenses).not.toContain('fetched:stale')
    expect(lenses).not.toContain('files:missing')
    expect(wrapper.text()).toContain('On every book')
  })

  it('opens the by-library grid with one library per cell, and warns when files are missing', async () => {
    const wrapper = await mountCard(MetadataHealthCard, { ...RESPONSES, '/api/v1/statistics/library-health': { ...HEALTH, filesMissing: 3 } })
    expect(wrapper.findAll('a').map((link) => lensOf(link.attributes('href')).lens)).toContain('files:missing')

    const byLibrary = wrapper.findAll('button').find((button) => button.text() === 'By library')
    await byLibrary!.trigger('click')
    const cells = wrapper.findAll('[role="cell"] a')
    expect(cells.length).toBeGreaterThan(0)
    expect(cells.map((cell) => lensOf(cell.attributes('href')).libraryIds)).toEqual(expect.arrayContaining(['1', '2']))
    expect(wrapper.find('[role="cell"] a[aria-label^="Comics, Page count"]').attributes('aria-label')).toBe(
      'Comics, Page count: 9 of 40 books missing',
    )
  })
})
