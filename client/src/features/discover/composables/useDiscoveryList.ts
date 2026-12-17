import { computed, ref, shallowRef } from 'vue'
import type { DiscoveryHiddenPage, DiscoverySavedPage } from '@bookorbit/types'
import { api } from '@/lib/api'

type Pages = { saved: DiscoverySavedPage; hidden: DiscoveryHiddenPage }

/** A reader's Saved or Hidden list, a page at a time. Reading it never reaches a site. */
export function useDiscoveryList<K extends keyof Pages>(list: K) {
  type Work = Pages[K]['works'][number]
  const works = shallowRef<Work[]>([])
  const loading = ref(false)
  const failed = ref(false)
  const loaded = ref(false)
  const nextOffset = ref<number | undefined>(0)

  async function load(more = false) {
    const offset = more ? nextOffset.value : 0
    if (loading.value || offset === undefined) return
    loading.value = true
    failed.value = false
    try {
      const response = await api(`/api/v1/discover/${list}?offset=${offset}`)
      if (!response.ok) throw new Error('Discover list failed')
      const page = (await response.json()) as Pages[K]
      works.value = more ? [...works.value, ...(page.works as Work[])] : (page.works as Work[])
      nextOffset.value = page.nextOffset
      loaded.value = true
    } catch {
      failed.value = true
    } finally {
      loading.value = false
    }
  }

  function drop(workKey: string) {
    works.value = works.value.filter((work) => work.workKey !== workKey)
  }

  return { works, loading, failed, loaded, hasMore: computed(() => nextOffset.value !== undefined), load, drop }
}
