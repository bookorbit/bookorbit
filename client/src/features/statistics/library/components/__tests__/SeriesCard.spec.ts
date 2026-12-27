import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import type { LibraryStatsSeriesResponse } from '@bookorbit/types'

vi.mock('@/lib/api', () => ({ api: vi.fn<(url: string) => Promise<Response>>() }))

vi.mock('@vueuse/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@vueuse/core')>()),
  useElementSize: () => ({ width: ref(1100), height: ref(400) }),
}))

vi.mock('../../../composables/useStatisticsConfig', () => ({
  useStatisticsConfig: () => ({ filters: ref({ libraryIds: [], booksOverTimeGranularity: 'monthly', booksOverTimeRange: 'last-year' }) }),
}))

import { api } from '@/lib/api'
import { i18n } from '@/i18n'
import { useHoverTip } from '../../../shared/composables/useHoverTip'
import { clearLibraryStatsCache } from '../../composables/useLibraryStatsQuery'
import SeriesCard from '../SeriesCard.vue'

const SERIES: LibraryStatsSeriesResponse = {
  libraryIds: [1],
  total: 1,
  withGaps: 0,
  series: [
    {
      id: 9,
      name: 'Tenths',
      books: 3,
      missingCount: 0,
      ladder: [
        { index: 3, status: 'read' },
        { index: null, seriesIndex: '3.10', status: 'read' },
        { index: null, status: 'unread' },
      ],
      truncated: false,
    },
  ],
}

async function mountCard() {
  vi.mocked(api).mockResolvedValue(new Response(JSON.stringify(SERIES), { status: 200 }))
  const page = { template: '<div />' }
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: page },
      { path: '/series', name: 'series', component: page },
      { path: '/series/:seriesId', name: 'series-detail', component: page },
    ],
  })
  await router.push('/')
  const wrapper = mount(SeriesCard, { global: { plugins: [router] } })
  await flushPromises()
  return wrapper
}

describe('SeriesCard', () => {
  beforeEach(() => {
    clearLibraryStatsCache()
    i18n.global.locale.value = 'en'
  })

  it('names a decimal number on its dot, and only the status of a book without a number', async () => {
    const wrapper = await mountCard()
    const tip = useHoverTip()

    const texts: (string | undefined)[] = []
    for (const dot of wrapper.findAll('li i')) {
      await dot.trigger('mouseenter')
      texts.push(tip.state.content?.lines[0]?.text)
    }

    expect(texts).toEqual(['No. 3: Read', 'No. 3.10: Read', 'Not started'])
    tip.hide()
  })
})
