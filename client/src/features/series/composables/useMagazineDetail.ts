import { computed, ref, shallowReactive, shallowRef, watch, type Ref } from 'vue'
import { titleOrderEpoch } from '@/composables/useTitleOrderPreference'
import type { BookCard, IssueYear, SeriesDetail, SeriesIssueGroup, SeriesUndatedGroup, SeriesYears } from '@bookorbit/types'
import { fetchSeriesBooks, fetchSeriesYears } from '../api/series'
import type { SortDirection } from '../types/series'
import { MAX_VISIBLE as FAN_COVERS } from './useCoverStack'
import { createIssuePages, ISSUE_PAGE_SIZE, type IssuePages } from './useIssuePages'
import type { MagazineSort } from './useMagazineViewPreference'

export type MagazineRow = {
  key: IssueYear
  group: SeriesIssueGroup | SeriesUndatedGroup
  open: boolean
  /** Set once the row was opened; closing the row keeps it. */
  list: IssuePages | null
}

type FlatList = { key: string; list: IssuePages }

type MagazineDetailOptions = {
  seriesId: number | null
  sort: Ref<MagazineSort>
  order: Ref<SortDirection>
  byYear: Ref<boolean>
  libraryId: Ref<number | null>
}

const keyOf = (group: SeriesIssueGroup): IssueYear => group.year ?? 'none'
const isMissing = (error: unknown) => error instanceof Error && error.message.includes('404')
/** Keeps the object on screen when a newer answer says the same, so nothing is drawn again. */
const settled = <T>(current: T, next: T): T => (JSON.stringify(current) === JSON.stringify(next) ? current : next)

/**
 * A magazine's page: its header, one row per year, and the issues of the rows that were opened.
 * Issues are only ever read a page at a time, for the part of a list that is in view.
 */
export function useMagazineDetail({ seriesId, sort, order, byYear, libraryId }: MagazineDetailOptions) {
  const info = shallowRef<SeriesDetail | null>(null)
  const years = shallowRef<SeriesYears | null>(null)
  const fanBooks = shallowRef<BookCard[]>([])
  const loading = ref(false)
  const failed = ref(false)
  const notFound = ref(seriesId === null)

  const openKeys = ref<ReadonlySet<IssueYear>>(new Set())
  const lists = shallowReactive(new Map<IssueYear, IssuePages>())
  const flat = shallowRef<FlatList | null>(null)
  /** The library the rows on screen were read for, which lags behind the picked one while its answer is on its way. */
  const shownLibraryId = ref<number | null>(null)
  let requestToken = 0
  let flatToken = 0
  let hasArrived = false
  /** Rows may stand in for a flat list that is still loading, but not on arrival, where they would only flash by. */
  const rowsSeen = ref(false)

  const groups = computed<SeriesIssueGroup[]>(() => {
    if (!years.value) return []
    const dated = order.value === 'asc' ? [...years.value.years].reverse() : years.value.years
    return years.value.undated ? [years.value.undated, ...dated] : dated
  })
  const issueCount = computed(() =>
    years.value ? groups.value.reduce((sum, group) => sum + group.bookCount, 0) : (info.value?.workCount ?? info.value?.bookCount ?? 0),
  )
  const readCount = computed(() => (years.value ? groups.value.reduce((sum, group) => sum + group.readCount, 0) : (info.value?.readCount ?? 0)))
  const yearCount = computed(() => years.value?.years.length ?? 0)
  const undatedCount = computed(() => years.value?.undated?.bookCount ?? 0)
  /** Nothing tells the issues apart but their numbers, so there are no years to group by. */
  const allUndated = computed(() => yearCount.value === 0 && undatedCount.value > 0)
  const wantsFlat = computed(() => sort.value !== 'seriesIndex' || !byYear.value || allUndated.value)

  const rows = computed<MagazineRow[]>(() =>
    groups.value.map((group) => {
      const key = keyOf(group)
      return { key, group, open: openKeys.value.has(key), list: lists.get(key) ?? null }
    }),
  )

  function issueLoader(year: IssueYear | null, listSort: MagazineSort, listOrder: SortDirection) {
    const library = shownLibraryId.value
    return async (page: number) => {
      const answer = await fetchSeriesBooks(seriesId!, {
        page,
        size: ISSUE_PAGE_SIZE,
        sort: listSort,
        order: listOrder,
        libraryId: library,
        collapseLinked: true,
        year,
      })
      return { items: answer.items, total: answer.total }
    }
  }

  function listOf(group: SeriesIssueGroup): IssuePages {
    const key = keyOf(group)
    const existing = lists.get(key)
    if (existing) return existing
    const list = createIssuePages(yearLoader(key, order.value), group.bookCount)
    lists.set(key, list)
    return list
  }

  /** Issues without a date have no newest, so they keep one order whichever way the years run. */
  function yearLoader(key: IssueYear, listOrder: SortDirection) {
    return issueLoader(key, 'seriesIndex', key === 'none' ? 'asc' : listOrder)
  }

  function setOpen(keys: Iterable<IssueYear>) {
    openKeys.value = new Set(keys)
    for (const group of groups.value) if (openKeys.value.has(keyOf(group))) listOf(group)
  }

  function toggleRow(key: IssueYear) {
    const next = new Set(openKeys.value)
    if (!next.delete(key)) next.add(key)
    setOpen(next)
  }

  const allOpen = computed(() => rows.value.length > 0 && rows.value.every((row) => row.open))

  function toggleAll() {
    setOpen(allOpen.value ? [] : groups.value.map(keyOf))
  }

  function applyYears(next: SeriesYears) {
    const known = new Map([...(years.value?.years ?? [])].map((group) => [group.year, group]))
    years.value = {
      years: next.years.map((group) => settled(known.get(group.year) ?? group, group)),
      undated: next.undated && settled(years.value?.undated ?? next.undated, next.undated),
    }
    const present = new Set(groups.value.map(keyOf))
    for (const key of lists.keys()) if (!present.has(key)) lists.delete(key)
    const stillOpen = [...openKeys.value].filter((key) => present.has(key))
    const newest = next.years[0]
    // Arriving, and after a library switch that left none of the open years.
    const arriving = !hasArrived || (openKeys.value.size > 0 && stillOpen.length === 0)
    // A library without issues closes what was open; the next one with issues is an arrival again.
    if (newest) hasArrived = true
    else if (openKeys.value.size > 0) hasArrived = false
    setOpen(arriving && newest ? [keyOf(newest)] : stillOpen)
  }

  async function readFan(library: number | null) {
    const page = { page: 0, size: FAN_COVERS, order: 'desc', libraryId: library, collapseLinked: true } as const
    const byDate = await fetchSeriesBooks(seriesId!, { ...page, sort: 'publishedDate' })
    const { bookCount, undatedCount: undated = 0 } = byDate.seriesInfo
    // The server sorts undated issues by number only in the series order.
    const byNumber = undated > 0 && undated === bookCount ? await fetchSeriesBooks(seriesId!, { ...page, sort: 'seriesIndex' }) : byDate
    return { info: byDate.seriesInfo, books: byNumber.items }
  }

  /** Reads the header and the rows. Issues on screen are read again after it, the others once they are looked at. */
  async function load(): Promise<void> {
    if (seriesId === null) return
    const token = ++requestToken
    const library = libraryId.value
    loading.value = true
    const [fanAnswer, yearsAnswer] = await Promise.allSettled([readFan(library), fetchSeriesYears(seriesId, { libraryId: library })])
    if (token !== requestToken) return
    loading.value = false

    if (fanAnswer.status === 'rejected') {
      if (isMissing(fanAnswer.reason)) notFound.value = true
      else failed.value = true
      return
    }
    notFound.value = false
    const next = fanAnswer.value.info
    // A book series has no years to read. The page moves on to the series' own.
    if (next.kind !== 'periodical') {
      failed.value = false
      info.value = { ...next }
      return
    }
    if (yearsAnswer.status === 'rejected') {
      failed.value = true
      return
    }

    failed.value = false
    info.value = info.value?.kind === next.kind ? settled(info.value, next) : next
    fanBooks.value = fanAnswer.value.books
    if (library !== shownLibraryId.value) {
      shownLibraryId.value = library
      lists.clear()
    }
    for (const list of lists.values()) list.markStale()
    flat.value?.list.markStale()
    applyYears(yearsAnswer.value)
    for (const group of groups.value) lists.get(keyOf(group))?.expect(group.bookCount)
    await showFlat()
  }

  /** The flat list is swapped in with its first issues, so the rows or the list before it stay until then. */
  async function showFlat(): Promise<void> {
    const token = ++flatToken
    if (!wantsFlat.value) {
      flat.value = null
      rowsSeen.value = true
      return
    }
    const key = [sort.value, order.value, shownLibraryId.value, titleOrderEpoch.value].join()
    if (flat.value?.key === key) return
    const list = createIssuePages(issueLoader(null, sort.value, order.value), issueCount.value)
    await list.ensure(0, ISSUE_PAGE_SIZE - 1)
    if (token === flatToken) flat.value = { key, list }
  }

  watch([sort, order, byYear], ([, nextOrder], [, previousOrder]) => {
    if (nextOrder !== previousOrder) turnLists(nextOrder)
    if (years.value) void showFlat()
  })
  watch(libraryId, () => void load())
  watch(titleOrderEpoch, () => {
    if (sort.value === 'title' && years.value) void showFlat()
  })

  /**
   * A year that is all here is turned around in place; one that is not starts over. So does one with
   * issues that name only a year: those close their year in either direction.
   */
  function turnLists(nextOrder: SortDirection) {
    for (const group of groups.value) {
      const key = keyOf(group)
      if (key === 'none' || !lists.has(key)) continue
      const loaded = lists.get(key)!.all()
      const turned = createIssuePages(yearLoader(key, nextOrder), group.bookCount)
      if (loaded?.every(({ issue }) => issue?.precision !== 'year')) turned.seed([...loaded].reverse())
      lists.set(key, turned)
    }
  }

  /** The newest issue in the first of these libraries that has one, for a reader whose own libraries hold none of the issues on screen. */
  async function findIssueIn(libraryIds: readonly number[]): Promise<BookCard | null> {
    for (const library of libraryIds) {
      if (shownLibraryId.value !== null && library !== shownLibraryId.value) continue
      const answer = await fetchSeriesBooks(seriesId!, { page: 0, size: 1, sort: 'seriesIndex', order: 'desc', libraryId: library })
      if (answer.items[0]) return answer.items[0]
    }
    return null
  }

  function replaceBook(updated: BookCard) {
    for (const list of lists.values()) list.replace(updated)
    flat.value?.list.replace(updated)
  }

  /** What is on screen belongs to the library picked before, and the picked one could not be read. */
  const switchFailed = computed(() => failed.value && info.value !== null && libraryId.value !== shownLibraryId.value)

  const showsRows = computed(() => years.value !== null && flat.value === null && (!wantsFlat.value || rowsSeen.value))

  return {
    info,
    fanBooks,
    rows,
    showsRows,
    flat,
    loading,
    failed,
    switchFailed,
    notFound,
    issueCount,
    readCount,
    yearCount,
    undatedCount,
    allUndated,
    allOpen,
    listOf,
    toggleRow,
    toggleAll,
    load,
    findIssueIn,
    replaceBook,
  }
}
