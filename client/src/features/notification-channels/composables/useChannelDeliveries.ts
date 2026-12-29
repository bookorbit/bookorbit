import { computed, ref } from 'vue'
import type { ChannelDelivery, ChannelDeliveryCounts, ChannelDeliveryFilter, ChannelDeliveryPage } from '@bookorbit/types'

import { createRequestGeneration } from '@/lib/async'
import { errorMessage } from '@/lib/api-json'
import type { SharedChannelsApi } from '../api/shared-channels'
import { isOnItsWay } from '../lib/channel-status'

export const PAGE_SIZE = 20
/** The most the server gives at once. */
const MAX_PAGE = 100
/** How far down a list is brought up to date. When more than that arrived, it starts from the top again. */
const MAX_READS = 10

/** Behind `b` in the log, which is newest first. */
const isOlder = (a: ChannelDelivery, b: ChannelDelivery) => a.createdAt < b.createdAt || (a.createdAt === b.createdAt && a.id < b.id)

/** The delivery log, page by page. Filters and counts come from the server. */
export function useChannelDeliveries(api: Pick<SharedChannelsApi, 'deliveries' | 'resend'>) {
  const filter = ref<ChannelDeliveryFilter>('all')
  const channelId = ref<number | null>(null)
  const items = ref<ChannelDelivery[]>([])
  const total = ref(0)
  const counts = ref<ChannelDeliveryCounts>({ all: 0, problems: 0, waiting: 0 })
  /** Where the page after the last message on screen begins. */
  const next = ref<string | null>(null)
  /** Another list was asked for, and nothing of it is there yet. */
  const loading = ref(false)
  const loadingMore = ref(false)
  const loaded = ref(false)
  const error = ref<string | null>(null)
  const moreError = ref<string | null>(null)
  const resendingIds = ref(new Set<string>())
  /** One for each filter and channel that is asked for. An answer to an older one is not mixed into the list. */
  const questions = createRequestGeneration()
  const refreshes = createRequestGeneration()

  const hasMore = computed(() => next.value !== null)

  const ask = (limit: number, cursor?: string): Promise<ChannelDeliveryPage> =>
    api.deliveries({ filter: filter.value, limit, cursor, channelId: channelId.value ?? undefined })
  const words = (reason: unknown) => errorMessage(reason, 'notificationChannels.failures.log')

  function count(page: ChannelDeliveryPage): void {
    total.value = page.total
    counts.value = page.counts
  }

  async function load(): Promise<void> {
    const question = questions.begin()
    items.value = []
    next.value = null
    error.value = null
    moreError.value = null
    loadingMore.value = false
    loading.value = true
    try {
      const page = await ask(PAGE_SIZE)
      if (!questions.isCurrent(question)) return
      items.value = page.items
      next.value = page.nextCursor
      count(page)
      loaded.value = true
    } catch (reason) {
      if (questions.isCurrent(question)) error.value = words(reason)
    } finally {
      if (questions.isCurrent(question)) loading.value = false
    }
  }

  async function loadMore(): Promise<void> {
    const cursor = next.value
    if (cursor === null || loadingMore.value) return
    const question = questions.current()
    moreError.value = null
    loadingMore.value = true
    try {
      const page = await ask(PAGE_SIZE, cursor)
      if (!questions.isCurrent(question) || next.value !== cursor) return
      items.value = [...items.value, ...page.items]
      next.value = page.nextCursor
      count(page)
    } catch (reason) {
      if (questions.isCurrent(question)) moreError.value = words(reason)
    } finally {
      if (questions.isCurrent(question)) loadingMore.value = false
    }
  }

  /**
   * Puts what is new on top and brings the rest up to date, without losing the pages below. Only
   * messages on their way still change, so it reads down to the last of them, or to the first one
   * that is known.
   */
  async function refresh(): Promise<void> {
    if (loading.value) return
    const question = questions.current()
    const refreshing = refreshes.begin()
    const isCurrent = () => questions.isCurrent(question) && refreshes.isCurrent(refreshing)
    const known = items.value
    const goalAt = Math.max(0, known.map(isOnItsWay).lastIndexOf(true))
    const goal = known[goalAt]
    const limit = Math.min(MAX_PAGE, PAGE_SIZE + goalAt)
    const rows: ChannelDelivery[] = []
    let cursor: string | null = null
    let reachesGoal = false
    try {
      for (let reads = 0; reads < MAX_READS && !reachesGoal; reads += 1) {
        const page: ChannelDeliveryPage = await ask(limit, cursor ?? undefined)
        if (!isCurrent()) return
        rows.push(...page.items)
        cursor = page.nextCursor
        const last = rows.at(-1)
        reachesGoal = cursor === null || !goal || !last || !isOlder(goal, last)
        count(page)
      }
      place(rows, cursor, reachesGoal)
      error.value = null
      loaded.value = true
    } catch (reason) {
      if (isCurrent()) error.value = words(reason)
    }
  }

  /** `rows` are the newest messages without a gap, and `cursor` is where they end. */
  function place(rows: ChannelDelivery[], cursor: string | null, reachesList: boolean): void {
    const oldest = items.value.at(-1)
    const last = rows.at(-1)
    if (oldest && reachesList) {
      const above = next.value === null ? rows : rows.filter((row) => !isOlder(row, oldest))
      const below = cursor !== null && last ? items.value.filter((item) => isOlder(item, last)) : []
      if (above.length + below.length > 0) {
        items.value = [...above, ...below]
        return
      }
    }
    items.value = rows
    next.value = cursor
  }

  function show(filterToShow: ChannelDeliveryFilter): Promise<void> {
    filter.value = filterToShow
    return load()
  }

  function showChannel(id: number | null): Promise<void> {
    channelId.value = id
    filter.value = 'all'
    return load()
  }

  /** Its messages went with the channel. */
  function forgetChannel(id: number): Promise<void> {
    if (channelId.value === id) return showChannel(null)
    items.value = items.value.filter((item) => item.channelId !== id)
    return refresh()
  }

  async function resend(delivery: ChannelDelivery): Promise<void> {
    resendingIds.value.add(delivery.id)
    try {
      await api.resend(delivery.id)
    } finally {
      resendingIds.value.delete(delivery.id)
    }
    await refresh()
  }

  return {
    filter,
    channelId,
    items,
    total,
    counts,
    loading,
    loadingMore,
    loaded,
    error,
    moreError,
    resendingIds,
    hasMore,
    load,
    loadMore,
    refresh,
    show,
    showChannel,
    forgetChannel,
    resend,
  }
}
