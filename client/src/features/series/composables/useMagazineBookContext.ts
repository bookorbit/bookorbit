import { computed, onActivated, onDeactivated, onMounted, onUnmounted, watch, type Ref } from 'vue'
import { useRoute } from 'vue-router'
import type { BookCard, SeriesDetail, SeriesIssueGroup } from '@bookorbit/types'
import { useBookNavigation } from '@/features/book/composables/useBookNavigation'
import type { BookSlot } from '@/features/book/composables/useBookWindow'
import type { IssuePages } from './useIssuePages'
import { ISSUE_PAGE_SIZE } from './useIssuePages'
import type { MagazineRow } from './useMagazineDetail'

const NOT_LOADED: BookSlot = { id: -1, placeholder: true }
/** Pages read to find an issue opened from the header, whose place in its year is not known. Enough for a daily. */
const LOOKUP_PAGES = 8

type ContextSource = {
  rows: Ref<MagazineRow[]>
  flat: Ref<{ list: IssuePages } | null>
  info: Ref<SeriesDetail | null>
  issueCount: Ref<number>
  listOf: (group: SeriesIssueGroup) => IssuePages
}

/**
 * Hands the book page the magazine's issues in the order this page shows them, so that previous and
 * next there run on through the years. The issue beside the open one is loaded then, even when it
 * sits in a closed year.
 */
export function useMagazineBookContext({ rows, flat, info, issueCount, listOf }: ContextSource) {
  const route = useRoute()
  const { bookIds, setBookSlotContext, registerLoadMore } = useBookNavigation()
  let active = true
  /** What this page handed over last. Another list replacing it ends this page's say in the matter. */
  let handedOver: number[] | null = null

  const sections = computed(() => {
    if (flat.value) return [{ start: 0, count: flat.value.list.total.value, group: null, list: flat.value.list }]
    let start = 0
    return rows.value.map(({ group, list }) => {
      const section = { start, count: group.bookCount, group, list }
      start += group.bookCount
      return section
    })
  })

  const slots = computed(() => {
    const result = Array.from<unknown, BookSlot>({ length: issueCount.value }, () => NOT_LOADED)
    for (const { start, count, list } of sections.value) {
      list?.forEachLoaded((book, position) => {
        if (position < count && start + position < result.length) result[start + position] = book
      })
    }
    return result
  })

  const isOurs = () => active || (handedOver !== null && bookIds.value === handedOver)

  function handOver() {
    if (!isOurs() || slots.value.length === 0) return
    setBookSlotContext(slots.value, slots.value.length)
    handedOver = bookIds.value
  }

  async function loadPosition(position: number): Promise<void> {
    const section = sections.value.find(({ start, count }) => position >= start && position < start + count)
    if (!section) return
    const list = section.list ?? (section.group && listOf(section.group))
    await list?.ensure(position - section.start, position - section.start)
  }

  function positionOf(bookId: number): number | null {
    for (const { start, list } of sections.value) {
      const position = list?.positionOf(bookId) ?? -1
      if (position >= 0) return start + position
    }
    return null
  }

  async function lookUp(bookId: number): Promise<number | null> {
    const named = [info.value?.latestIssue, info.value?.readingIssue].find((issue) => issue?.bookId === bookId)
    const year = named?.issue.date ? Number(named.issue.date.slice(0, 4)) : null
    const section = sections.value.find(({ group }) => group !== null && group.year === year)
    if (!section?.group || year === null) return null
    const list = listOf(section.group)
    for (let page = 0; page < LOOKUP_PAGES && page * ISSUE_PAGE_SIZE < section.count; page++) {
      await list.ensure(page * ISSUE_PAGE_SIZE, page * ISSUE_PAGE_SIZE)
      const position = positionOf(bookId)
      if (position !== null) return position
    }
    return null
  }

  async function loadNeighbours(bookId: number): Promise<void> {
    if (!isOurs()) return
    const position = positionOf(bookId) ?? (await lookUp(bookId))
    if (position === null) return
    await Promise.all([loadPosition(position - 1), loadPosition(position + 1)])
    handOver()
  }

  const openBookId = computed(() => (route.name === 'book-detail' ? Number(route.params.bookId) || null : null))

  function registerLoader() {
    registerLoadMore(async () => {
      if (openBookId.value !== null) await loadNeighbours(openBookId.value)
    })
  }

  watch(slots, handOver)
  watch(openBookId, (bookId) => {
    if (bookId !== null) void loadNeighbours(bookId)
  })

  onMounted(registerLoader)
  onActivated(() => {
    active = true
    registerLoader()
    handOver()
  })
  onDeactivated(() => {
    active = false
  })
  onUnmounted(() => {
    active = false
    if (isOurs()) registerLoadMore(null)
  })

  /** The first loaded issue that passes, in the order on screen. */
  function firstLoaded(matches: (book: BookCard) => boolean): BookCard | null {
    return (slots.value.find((slot) => slot !== NOT_LOADED && matches(slot as BookCard)) as BookCard | undefined) ?? null
  }

  return { firstLoaded, loadPosition }
}
