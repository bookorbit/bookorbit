import { computed, ref, shallowRef } from 'vue'
import type { DiscoveryConfig } from '@bookorbit/types'
import { api } from '@/lib/api'

const endpoint = '/api/v1/discover/config'

export function useDiscoveryConfig() {
  const saved = shallowRef<DiscoveryConfig>()
  const draft = ref<DiscoveryConfig>()
  const busy = ref(false)
  const error = ref<'loadFailed' | 'saveFailed'>()
  const dirty = computed(() => JSON.stringify(draft.value) !== JSON.stringify(saved.value))

  function discard() {
    // A deep copy: the draft's nested source settings must not edit the saved ones.
    if (saved.value) draft.value = structuredClone(saved.value)
    error.value = undefined
  }

  async function sync(update?: DiscoveryConfig) {
    if (busy.value) return false
    busy.value = true
    error.value = undefined
    try {
      const response = await api(
        endpoint,
        update
          ? {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(update),
            }
          : undefined,
      )
      if (!response.ok) throw new Error('Discovery configuration unavailable')
      saved.value = (await response.json()) as DiscoveryConfig
      discard()
      return true
    } catch {
      error.value = update ? 'saveFailed' : 'loadFailed'
      return false
    } finally {
      busy.value = false
    }
  }

  return { draft, dirty, busy, error, discard, load: () => sync(), save: () => draft.value && sync(draft.value) }
}
