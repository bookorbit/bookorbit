import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent, nextTick, ref, type PropType } from 'vue'
import type { BookCard } from '@bookorbit/types'
import { activateI18nLocale } from '@/i18n'
import { createIssuePages, type IssuePageLoader } from '../../composables/useIssuePages'
import { SCROLL_WINDOWS_KEY, type ScrollViewport } from '../../composables/useScrollWindows'
import MagazineIssueGrid from './MagazineIssueGrid.vue'

const CardStub = defineComponent({
  name: 'BookCoverCard',
  props: { book: { type: Object as PropType<BookCard>, required: true } },
  emits: ['action', 'update:book', 'status-change'],
  template: '<article>{{ book.id }}<slot name="badge" /></article>',
})

const loader = (total: number) =>
  vi.fn<IssuePageLoader>(async (page) => ({
    items: Array.from({ length: Math.min(50, total - page * 50) }, (_, index) => ({ id: page * 50 + index }) as BookCard),
    total,
  }))

/** 5 covers a row, 100px tall with 20px below and 10px between rows: 130px from row to row. */
function mountGrid(load: IssuePageLoader, total: number) {
  const pages = createIssuePages(load, total)
  let measure!: (viewport: ScrollViewport) => void
  const wrapper = mount(MagazineIssueGrid, {
    props: { pages, label: 'Issues of 1930', columns: 5, tileWidth: 66, coverHeight: 100, captionHeight: 20, gap: 10, coverAspectRatio: '2/3' },
    global: {
      stubs: { BookCoverCard: CardStub, BookCoverSkeleton: { template: '<i class="skeleton" />' }, MagazineIssueCaption: true },
      provide: {
        [SCROLL_WINDOWS_KEY as symbol]: {
          scroller: ref(null),
          scrolling: ref(false),
          register: (next: typeof measure) => {
            measure = next
            return () => undefined
          },
        },
      },
    },
  })
  async function look(top: number, height = 600) {
    measure({ top, bottom: top + height })
    await nextTick()
    await vi.advanceTimersByTimeAsync(400)
  }
  /** One frame of a drag on the scrollbar. */
  async function scroll(top: number) {
    measure({ top, bottom: top + 600 })
    await nextTick()
    await vi.advanceTimersByTimeAsync(16)
  }
  return { wrapper, pages, look, scroll }
}

beforeEach(async () => {
  vi.useFakeTimers()
  await activateI18nLocale('en')
})

afterEach(() => {
  vi.useRealTimers()
})

describe('MagazineIssueGrid', () => {
  it('holds room for a thousand issues and draws those around the screen', async () => {
    const load = loader(1000)
    const { wrapper, look } = mountGrid(load, 1000)
    expect(wrapper.get('[data-testid="issue-grid"]').attributes('style')).toContain(`height: ${200 * 130 - 10}px`)
    expect(load).not.toHaveBeenCalled()

    await look(0)
    expect(wrapper.findAll('article')).toHaveLength(40)
    expect(load.mock.calls.map(([page]) => page)).toEqual([0])

    await look(13_000)
    expect(wrapper.findAll('li').length).toBeLessThanOrEqual(60)
    const first = wrapper.get('li')
    expect(Number(first.attributes('aria-posinset'))).toBeGreaterThan(450)
    expect(first.attributes('aria-setsize')).toBe('1000')
  })

  it('hands the cards of a row that leaves to the one that enters, in reading order', async () => {
    const { wrapper, look } = mountGrid(loader(1000), 1000)
    await look(1300)
    const before = new Set(wrapper.findAll('li').map((item) => item.element))
    await look(1300 + 260)
    const items = wrapper.findAll('li')
    expect(items.every((item) => before.has(item.element))).toBe(true)
    const places = items.map((item) => Number(item.attributes('aria-posinset')))
    expect(places).toEqual(places.map((_, index) => places[0]! + index))
    expect(items.map((item) => Number(item.text()) + 1)).toEqual(places)
  })

  it('reads only where a fast scroll comes to rest', async () => {
    const load = loader(36_500)
    const { wrapper, look, scroll } = mountGrid(load, 36_500)
    await look(0)
    load.mockClear()
    for (let step = 1; step <= 8; step++) await scroll(step * 100_000)
    expect(load.mock.calls.length).toBeLessThanOrEqual(2)
    await vi.advanceTimersByTimeAsync(400)
    const rested = Math.floor(800_000 / 130) * 5
    expect(load.mock.calls.map(([page]) => page)).toContain(Math.floor(rested / 50))
    expect(wrapper.findAll('.skeleton')).toHaveLength(0)
  })

  it('draws nothing while it is far from the screen', async () => {
    const load = loader(100)
    const { wrapper, look } = mountGrid(load, 100)
    await look(-9_000)
    expect(wrapper.findAll('li')).toHaveLength(0)
    expect(load).not.toHaveBeenCalled()
  })

  it('offers to try again in place when its issues do not load', async () => {
    const load = loader(10)
    load.mockRejectedValueOnce(new Error('offline'))
    const { wrapper, look } = mountGrid(load, 10)
    await look(0)
    expect(wrapper.get('[role="alert"]').text()).toContain("Couldn't load these issues.")
    expect(wrapper.findAll('article')).toHaveLength(0)
    await wrapper.get('[role="alert"] button').trigger('click')
    await vi.advanceTimersByTimeAsync(100)
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(wrapper.findAll('article')).toHaveLength(10)
  })

  it('reads again what is on screen once it is out of date', async () => {
    const load = loader(10)
    const { pages, look } = mountGrid(load, 10)
    await look(0)
    pages.markStale()
    await vi.advanceTimersByTimeAsync(100)
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('marks an undated special on its cover and passes on what a card does', async () => {
    const special = { id: 1, issue: { date: null, special: true } } as unknown as BookCard
    const { wrapper, look } = mountGrid(async () => ({ items: [special], total: 1 }), 1)
    await look(0)
    expect(wrapper.get('article').text()).toContain('Special')
    const card = wrapper.getComponent(CardStub)
    card.vm.$emit('action', 'delete')
    card.vm.$emit('status-change', { status: 'read' })
    expect(wrapper.emitted('action')).toEqual([[special, 'delete']])
    expect(wrapper.emitted('status-change')).toEqual([[special, { status: 'read' }]])
  })
})
