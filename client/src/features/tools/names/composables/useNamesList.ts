import { computed, onScopeDispose, ref, shallowRef, watch, type Ref } from 'vue'
import type {
  BlockedGenresPage,
  EntityType,
  KeptApartPage,
  LookAlikes,
  NameCounts,
  NameFilter,
  NameRulesPage,
  NamesPage,
  NamesSummary,
  SameNameGroups,
} from '@bookorbit/types'
import { fetchBlockedGenres, fetchKeptApart, fetchLookAlikes, fetchNameRules, fetchNames, fetchNamesSummary, fetchSameNames } from '../../api/names'
import type { NamesAddress } from '../lib/address'
import { isRemembered } from '../lib/kinds'

/** What came back, with what it was asked for: the table draws this, not what was clicked a moment ago. */
export type NamesContent =
  | { shape: 'rows'; kind: EntityType; filter: Exclude<NameFilter, 'same' | 'similar'>; search: string; data: NamesPage }
  | { shape: 'same'; kind: EntityType; search: string; data: SameNameGroups }
  | { shape: 'similar'; kind: EntityType; search: string; data: LookAlikes }
  | { shape: 'merges'; search: string; data: NameRulesPage }
  | { shape: 'kept-apart'; search: string; data: KeptApartPage }
  | { shape: 'blocked-genres'; search: string; data: BlockedGenresPage }

async function request(address: NamesAddress, signal: AbortSignal): Promise<NamesContent> {
  const { section, filter, search, page, pageSize, sort, order } = address
  const paged = { search, page, pageSize }
  if (section === 'merges') return { shape: section, search, data: await fetchNameRules(paged, signal) }
  if (section === 'kept-apart') return { shape: section, search, data: await fetchKeptApart(paged, signal) }
  if (section === 'blocked-genres') return { shape: section, search, data: await fetchBlockedGenres(paged, signal) }
  if (filter === 'same') return { shape: 'same', kind: section, search, data: await fetchSameNames(section, search, signal) }
  if (filter === 'similar') return { shape: 'similar', kind: section, search, data: await fetchLookAlikes(section, paged, signal) }
  return { shape: 'rows', kind: section, filter, search, data: await fetchNames(section, { filter, sort, order, ...paged }, signal) }
}

export function useNamesList(address: Readonly<Ref<NamesAddress>>) {
  const content = shallowRef<NamesContent | null>(null)
  const counts = shallowRef<NameCounts | null>(null)
  const summary = shallowRef<NamesSummary | null>(null)
  const loading = ref(false)
  const failed = ref(false)
  let running: AbortController | null = null

  async function load(): Promise<void> {
    running?.abort()
    const current = new AbortController()
    running = current
    loading.value = true
    failed.value = false
    try {
      const next = await request(address.value, current.signal)
      if (running !== current) return
      content.value = next
      if ('counts' in next.data) counts.value = next.data.counts
    } catch {
      if (running === current) failed.value = true
    } finally {
      if (running === current) loading.value = false
    }
  }

  async function loadSummary(): Promise<void> {
    try {
      summary.value = await fetchNamesSummary()
    } catch {
      // The numbers down the side are an extra; a failure leaves them as they were.
    }
  }

  async function reload(): Promise<void> {
    await Promise.all([load(), loadSummary()])
  }

  watch(
    () => address.value.section,
    (section) => {
      if (!isRemembered(section)) counts.value = null
    },
  )
  watch(
    () => {
      const { section, filter, search, page, pageSize, sort, order } = address.value
      return [section, filter, search, page, pageSize, sort, order].join('\n')
    },
    () => void load(),
  )
  onScopeDispose(() => running?.abort())

  /** True while the table still shows another kind or filter than the one picked. */
  const outdated = computed(() => {
    const shown = content.value
    const { section, filter } = address.value
    if (!shown) return true
    if (isRemembered(section)) return shown.shape !== section
    if (!('kind' in shown) || shown.kind !== section) return true
    return (shown.shape === 'rows' ? shown.filter : shown.shape) !== filter
  })

  return { content, counts, summary, loading, failed, outdated, load, loadSummary, reload }
}
