import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { activateI18nLocale } from '@/i18n'
import { resetLibraries } from '@/features/library/composables/useLibraries'
import ExportHistoryDialog from '../components/ExportHistoryDialog.vue'
import ShareImageDialog from '../components/ShareImageDialog.vue'
import ReadingHistoryView from '../views/ReadingHistoryView.vue'

const mocks = vi.hoisted(() => ({ api: vi.fn<(url: string) => Promise<Response>>() }))

vi.mock('@/lib/api', () => ({ api: mocks.api }))
vi.mock('@/features/auth/composables/useAuth', () => ({ useAuth: () => ({ user: { value: null } }) }))

async function openHistory(address: string) {
  const routes = [{ path: '/reading-history', name: 'reading-history', component: ReadingHistoryView }]
  const router = createRouter({ history: createMemoryHistory(), routes })
  await router.push(address)
  const stubs = {
    PageTitleRow: true,
    HistoryList: true,
    HistoryCoverWall: true,
    HistoryRail: true,
    ShareImageDialog: true,
    ExportHistoryDialog: true,
  }
  const wrapper = mount(ReadingHistoryView, { global: { plugins: [router], stubs } })
  await flushPromises()
  return { wrapper, router }
}

/** The library each request for the list and the summary was narrowed to. */
const asked = () =>
  mocks.api.mock.calls
    .map(([url]) => new URL(url, 'http://localhost'))
    .filter(({ pathname }) => pathname.startsWith('/api/v1/reading-history'))
    .map(({ pathname, searchParams }) => [pathname.endsWith('/summary') ? 'summary' : 'list', searchParams.get('libraryId')])
    .sort()

enableAutoUnmount(afterEach)

beforeEach(() => {
  activateI18nLocale('en')
  resetLibraries()
  localStorage.clear()
  mocks.api.mockReset()
  mocks.api.mockImplementation(async (url) => {
    if (url.startsWith('/api/v1/libraries'))
      return Response.json([
        { id: 1, name: 'Novels' },
        { id: 2, name: 'Comics' },
      ])
    if (url.includes('/summary')) return Response.json({ years: [], months: [], outcomes: { completed: 0, skimmed: 0, abandoned: 0 } })
    return Response.json({ items: [], total: 0, months: [] })
  })
})

describe('ReadingHistoryView library filter', () => {
  it('narrows the list and the summary, and keeps the choice in the address', async () => {
    const { wrapper, router } = await openHistory('/reading-history')
    expect(asked()).toEqual([
      ['list', null],
      ['summary', null],
    ])

    mocks.api.mockClear()
    await wrapper.get('select[aria-label="Library"]').setValue('2')
    await flushPromises()
    expect(asked()).toEqual([
      ['list', '2'],
      ['summary', '2'],
    ])
    expect(router.currentRoute.value.query).toEqual({ library: '2' })
  })

  it('goes along into the export and the share image', async () => {
    const { wrapper } = await openHistory('/reading-history?library=2')
    expect(asked()).toEqual([
      ['list', '2'],
      ['summary', '2'],
    ])
    expect(wrapper.findComponent(ExportHistoryDialog).props('params')).toMatchObject({ libraryId: 2 })
    expect(wrapper.findComponent(ShareImageDialog).props('libraryId')).toBe(2)
  })

  it('says that filters are on when a library has no reads', async () => {
    const plain = await openHistory('/reading-history')
    const none = plain.wrapper.get('section').text()
    const narrowed = await openHistory('/reading-history?library=2')
    expect(narrowed.wrapper.get('section').text()).toContain('match')
    expect(none).not.toContain('match')
  })
})
