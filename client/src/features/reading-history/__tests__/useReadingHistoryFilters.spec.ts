import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { defineComponent, nextTick } from 'vue'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import { useReadingHistoryFilters } from '../composables/useReadingHistoryFilters'

async function open(address = '/reading-history') {
  let history!: ReturnType<typeof useReadingHistoryFilters>
  const Page = defineComponent({
    setup() {
      history = useReadingHistoryFilters(2026)
      return () => null
    },
  })
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/reading-history', name: 'reading-history', component: Page },
      { path: '/book/:bookId', component: { render: () => null } },
      { path: '/slow', component: () => new Promise((resolve) => setTimeout(() => resolve({ render: () => null }), 500)) },
    ],
  })
  await router.push(address)
  mount(RouterView, { global: { plugins: [router] } })
  return { ...history, router, query: () => router.currentRoute.value.query }
}

enableAutoUnmount(afterEach)

beforeEach(() => {
  localStorage.clear()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('useReadingHistoryFilters', () => {
  it('opens on the library a link names', async () => {
    const { filters } = await open('/reading-history?library=3&year=2024')
    expect(filters).toMatchObject({ libraryId: 3, year: 2024 })
  })

  it('keeps the library in the address beside the other filters, and takes it out again', async () => {
    const { filters, query } = await open('/reading-history?year=2024')
    filters.libraryId = 3
    await flushPromises()
    expect(query()).toEqual({ year: '2024', library: '3' })

    filters.libraryId = null
    await flushPromises()
    expect(query()).toEqual({ year: '2024' })
  })

  it('follows the address, as when going back', async () => {
    const { filters, router } = await open('/reading-history?library=3')
    await router.push('/reading-history?library=4')
    await flushPromises()
    expect(filters.libraryId).toBe(4)
    await router.push('/reading-history')
    await flushPromises()
    expect(filters.libraryId).toBeNull()
  })

  it('keeps the library while the period changes', async () => {
    const { filters, setYear, query } = await open('/reading-history?library=3')
    setYear(2025)
    await flushPromises()
    expect(filters.libraryId).toBe(3)
    expect(query()).toEqual({ library: '3', year: '2025' })
  })

  it('does not take back a space typed between two words', async () => {
    const { filters, query } = await open()
    vi.useFakeTimers()
    filters.search = 'good '
    await nextTick()
    await vi.advanceTimersByTimeAsync(400)
    expect(query()).toEqual({ search: 'good' })
    expect(filters.search).toBe('good ')
  })

  it('does not hold the reader back when the next page is slow to arrive', async () => {
    const { filters, router } = await open()
    vi.useFakeTimers()
    filters.search = 'dune'
    await nextTick()
    await vi.advanceTimersByTimeAsync(80)
    void router.push('/slow')
    await vi.advanceTimersByTimeAsync(600)
    expect(router.currentRoute.value.fullPath).toBe('/slow')
  })

  it('leaves the address of the next page alone when a search was just typed', async () => {
    const { filters, router } = await open()
    vi.useFakeTimers()
    filters.search = 'dune'
    await nextTick()
    await router.push('/book/10?tab=reading-log')
    await vi.advanceTimersByTimeAsync(400)
    expect(router.currentRoute.value.fullPath).toBe('/book/10?tab=reading-log')
  })
})
