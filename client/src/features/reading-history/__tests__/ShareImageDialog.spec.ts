import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { READING_HISTORY_PAGE_SIZE_MAX } from '@bookorbit/types'
import { activateI18nLocale } from '@/i18n'
import ShareImageDialog from '../components/ShareImageDialog.vue'
import type * as SharePoster from '../lib/share-poster'

const mocks = vi.hoisted(() => ({ api: vi.fn<(url: string) => Promise<Response>>() }))

vi.mock('@/lib/api', () => ({ api: mocks.api }))
vi.mock('@/features/auth/composables/useAuth', () => ({ useAuth: () => ({ user: { value: null } }) }))
// jsdom has no canvas to draw on.
vi.mock('../lib/share-poster', async (original) => ({ ...(await original<typeof SharePoster>()), drawPoster: () => {} }))

function answer(total: number) {
  mocks.api.mockImplementation(async (url) => {
    if (url.includes('/summary')) return Response.json({ months: [], years: [], outcomes: { completed: total, skimmed: 0, abandoned: 0 } })
    const offset = Number(new URL(url, 'http://localhost').searchParams.get('offset'))
    const items = Array.from({ length: Math.min(READING_HISTORY_PAGE_SIZE_MAX, total - offset) }, (_, index) => ({
      id: offset + index + 1,
      bookId: null,
      title: 'Dune',
      endedOn: '2026-05-10',
      pageCount: 412,
    }))
    return Response.json({ items, total })
  })
}

async function openShare(libraryId: number | null) {
  const wrapper = mount(ShareImageDialog, { props: { year: 2026, quarter: null, libraryId, open: false }, attachTo: document.body })
  await wrapper.setProps({ open: true })
  await flushPromises()
  return wrapper
}

const asked = () =>
  mocks.api.mock.calls.map(([url]) => {
    const { pathname, searchParams } = new URL(url, 'http://localhost')
    return [pathname.replace('/api/v1/reading-history', '') || '/', searchParams.get('libraryId'), searchParams.get('year')]
  })

enableAutoUnmount(afterEach)

beforeEach(() => {
  activateI18nLocale('en')
  mocks.api.mockReset()
  Object.defineProperty(document, 'fonts', { configurable: true, value: { load: async () => [] } })
})

afterEach(() => {
  Reflect.deleteProperty(document, 'fonts')
})

describe('ShareImageDialog', () => {
  it('counts only the reads and the hours of the library History is narrowed to', async () => {
    answer(3)
    await openShare(3)
    expect(asked()).toEqual([
      ['/', '3', '2026'],
      ['/summary', '3', '2026'],
    ])
    expect(document.body.textContent).toContain('2026')
  })

  it('stays in that library on every further page', async () => {
    answer(READING_HISTORY_PAGE_SIZE_MAX + 1)
    await openShare(3)
    const pages = asked().filter(([path]) => path === '/')
    expect(pages).toHaveLength(2)
    expect(pages.every(([, libraryId]) => libraryId === '3')).toBe(true)
  })

  it('covers every library when none is chosen', async () => {
    answer(3)
    await openShare(null)
    expect(asked()).toEqual([
      ['/', null, '2026'],
      ['/summary', null, '2026'],
    ])
  })

  it('follows the library when it is opened again', async () => {
    answer(3)
    const wrapper = await openShare(3)
    await wrapper.setProps({ open: false, libraryId: 4 })
    mocks.api.mockClear()
    await wrapper.setProps({ open: true })
    await flushPromises()
    expect(asked().map(([, libraryId]) => libraryId)).toEqual(['4', '4'])
  })
})
