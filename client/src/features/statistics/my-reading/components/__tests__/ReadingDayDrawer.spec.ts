import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DOMWrapper, enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import type { ReadingDayResponse } from '@bookorbit/types'
import { activateI18nLocale } from '@/i18n'
import { useStatisticsConfig } from '../../../composables/useStatisticsConfig'
import { clearMyReadingCache } from '../../composables/useMyReadingQuery'
import { useReadingDayDrawer } from '../../composables/useReadingDayDrawer'
import ReadingDayDrawer from '../ReadingDayDrawer.vue'

const mocks = vi.hoisted(() => ({ api: vi.fn<(url: string) => Promise<Response>>() }))

vi.mock('@/lib/api', () => ({ api: mocks.api }))
vi.mock('@/features/auth/composables/useAuth', () => ({ useAuth: () => ({ user: { value: null } }) }))

const { selectedDay, openDay, close } = useReadingDayDrawer()
const { filters } = useStatisticsConfig()

const READ: ReadingDayResponse = { day: '2026-12-20', timezone: 'UTC', readingSeconds: 2880, listeningSeconds: 0, sessionsCount: 1, sessions: [] }

async function openDrawer(day: string, libraryIds: number[] = []) {
  filters.value = { ...filters.value, libraryIds }
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/statistics', component: ReadingDayDrawer },
      { path: '/timeline', name: 'reading-timeline', component: { template: '<p />' } },
      { path: '/book/:bookId', name: 'book-detail', component: { template: '<p />' } },
    ],
  })
  await router.push('/statistics')
  mount(ReadingDayDrawer, { global: { plugins: [router, createPinia()] }, attachTo: document.body })
  openDay(day)
  await flushPromises()
  const link = () => {
    const found = [...document.querySelectorAll('a')].find((candidate) => candidate.textContent?.trim() === 'Open in Timeline')
    return found && new DOMWrapper(found)
  }
  return { router, link }
}

enableAutoUnmount(afterEach)

beforeEach(() => {
  activateI18nLocale('en')
  clearMyReadingCache()
  mocks.api.mockReset()
  mocks.api.mockImplementation(async () => Response.json(READ))
})

afterEach(() => {
  close()
  filters.value = { ...filters.value, libraryIds: [] }
})

describe('ReadingDayDrawer link to the Timeline', () => {
  it('goes to the day the drawer is open on, and closes the drawer', async () => {
    const { router, link } = await openDrawer('2026-12-20')
    expect(link()!.attributes('href')).toBe('/timeline?day=2026-12-20')
    await link()!.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe('/timeline?day=2026-12-20')
    expect(selectedDay.value).toBeNull()
  })

  it('takes a single picked library along, but not several, which the Timeline cannot show', async () => {
    const one = await openDrawer('2026-12-20', [3])
    expect(one.link()!.attributes('href')).toBe('/timeline?day=2026-12-20&library=3')
    close()
    await flushPromises()
    const two = await openDrawer('2026-12-20', [3, 4])
    expect(two.link()!.attributes('href')).toBe('/timeline?day=2026-12-20')
  })

  it('is left out on a day without reading, which the Timeline has nothing for', async () => {
    mocks.api.mockImplementation(async () => Response.json({ ...READ, day: '2026-12-19', readingSeconds: 0, sessionsCount: 0 }))
    const { link } = await openDrawer('2026-12-19')
    expect(link()).toBeUndefined()
  })
})
