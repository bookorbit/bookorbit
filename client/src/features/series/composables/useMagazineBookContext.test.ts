import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, KeepAlive, h, nextTick, reactive, ref, shallowRef } from 'vue'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import type { BookCard, SeriesDetail, SeriesIssueGroup } from '@bookorbit/types'
import { useBookNavigation } from '@/features/book/composables/useBookNavigation'
import { createIssuePages, type IssuePages } from './useIssuePages'
import { useMagazineBookContext } from './useMagazineBookContext'
import type { MagazineRow } from './useMagazineDetail'

const route = vi.hoisted(() => ({ current: null as unknown as { name: string; params: Record<string, string> } }))
vi.mock('vue-router', () => ({ useRoute: () => route.current }))

const navigation = useBookNavigation()
let wrapper: VueWrapper | null = null

/** Three years of 3, 120 and 2 issues, newest first: ids 1..3, 101..220 and 901..902. */
function makeYears() {
  const shape = [
    { year: 1930, first: 1, count: 3 },
    { year: 1929, first: 101, count: 120 },
    { year: 1928, first: 901, count: 2 },
  ]
  const loads: string[] = []
  const lists = new Map<number, IssuePages>()
  const rows = shallowRef<MagazineRow[]>(
    shape.map(({ year, count }) => ({ key: year, group: { year, bookCount: count } as SeriesIssueGroup, open: false, list: null })),
  )
  const listOf = (group: SeriesIssueGroup) => {
    const year = group.year!
    const { first, count } = shape.find((entry) => entry.year === year)!
    const list = createIssuePages(async (page) => {
      loads.push(`${year}:${page}`)
      const items = Array.from({ length: Math.min(50, count - page * 50) }, (_, index) => ({ id: first + page * 50 + index }) as BookCard)
      return { items, total: count }
    }, count)
    lists.set(year, list)
    rows.value = rows.value.map((row) => (row.key === year ? { ...row, list } : row))
    return list
  }
  return { rows, listOf, loads, lists }
}

function mountPage(info: Partial<SeriesDetail> = {}) {
  const years = makeYears()
  let context!: ReturnType<typeof useMagazineBookContext>
  const Page = defineComponent({
    setup() {
      context = useMagazineBookContext({
        rows: years.rows,
        flat: ref(null),
        info: ref(info as SeriesDetail),
        issueCount: ref(125),
        listOf: years.listOf,
      })
      return () => h('div')
    },
  })
  const shown = ref(true)
  wrapper = mount(() => h(KeepAlive, null, { default: () => (shown.value ? h(Page) : null) }))
  async function openBook(id: number) {
    route.current.name = 'book-detail'
    route.current.params = { bookId: String(id) }
    shown.value = false
    await flushPromises()
  }
  return { ...years, context, shown, openBook }
}

beforeEach(() => {
  route.current = reactive({ name: 'magazine-detail', params: {} })
  navigation.setBookContext([], 0)
})
afterEach(() => wrapper?.unmount())

describe('useMagazineBookContext', () => {
  it('counts every issue and runs on into the next year, loading only the page beside the open issue', async () => {
    const page = mountPage()
    await page.listOf(page.rows.value[0]!.group).ensure(0, 2)
    await nextTick()
    await page.openBook(3)
    expect(navigation.currentIndex(3)).toBe(2)
    expect(navigation.total.value).toBe(125)
    expect(navigation.getPrevId(3)).toBe(2)
    expect(await navigation.getNextId(3)).toBe(101)
    expect(page.loads).toEqual(['1930:0', '1929:0'])
  })

  it('goes on loading while the reader pages through a long year', async () => {
    const page = mountPage()
    await page.listOf(page.rows.value[1]!.group).ensure(0, 0)
    await page.openBook(150)
    expect(await navigation.getNextId(150)).toBe(151)
    expect(page.loads).toEqual(['1929:0', '1929:1'])
  })

  it('finds the place of the issue being read in a year that was never opened', async () => {
    const page = mountPage({ readingIssue: { bookId: 170, issue: { date: '1929-03-01' } } as unknown as SeriesDetail['readingIssue'] })
    await page.openBook(170)
    expect(navigation.currentIndex(170)).toBe(3 + 69)
    expect(navigation.getPrevId(170)).toBe(169)
    expect(await navigation.getNextId(170)).toBe(171)
  })

  it('leaves the neighbours alone once another list has handed over its own', async () => {
    const page = mountPage()
    await page.listOf(page.rows.value[0]!.group).ensure(0, 2)
    await nextTick()
    await page.openBook(3)
    navigation.setBookContext([7, 8, 9], 3)
    route.current.params = { bookId: '8' }
    await flushPromises()
    await page.lists.get(1930)!.ensure(0, 2)
    page.lists.get(1930)!.replace({ id: 3, title: 'Renamed' } as BookCard)
    await flushPromises()
    expect(navigation.bookIds.value).toEqual([7, 8, 9])

    page.shown.value = true
    await flushPromises()
    expect(navigation.currentIndex(3)).toBe(2)
  })

  it('gives the first loaded issue that passes', async () => {
    const { listOf, rows, context } = mountPage()
    expect(context.firstLoaded(() => true)).toBeNull()
    await listOf(rows.value[0]!.group).ensure(0, 2)
    expect(context.firstLoaded((book) => book.id > 1)?.id).toBe(2)
    await context.loadPosition(124)
    expect(context.firstLoaded((book) => book.id > 900)?.id).toBe(901)
  })
})
