import { ref } from 'vue'
import type { IndexerAccountStatus } from '@bookorbit/types'

import { api } from '@/lib/api'

const BASE_PATH = '/api/v1/admin/request-indexers'

/**
 * The account behind one indexer, read on demand. Each read asks the source, so it happens when the
 * settings editor opens and when somebody asks again, never on a timer.
 */
export function useIndexerAccount() {
  const status = ref<IndexerAccountStatus | null>(null)
  const loading = ref(false)
  /** The source's own sentence where it gave one; an empty string where it gave nothing. */
  const error = ref<string | null>(null)
  /** Bumped per read, so an editor switched to another source cannot be answered with the last one's. */
  let generation = 0

  async function load(id: number): Promise<void> {
    const mine = ++generation
    loading.value = true
    error.value = null
    try {
      const res = await api(`${BASE_PATH}/${id}/account`)
      if (mine !== generation) return
      if (res.ok) {
        status.value = (await res.json()) as IndexerAccountStatus
        return
      }
      status.value = null
      const body = (await res.json().catch(() => ({}))) as { message?: string | string[] }
      error.value = (Array.isArray(body.message) ? body.message[0] : body.message) ?? ''
    } catch {
      if (mine === generation) {
        status.value = null
        error.value = ''
      }
    } finally {
      if (mine === generation) loading.value = false
    }
  }

  function reset(): void {
    generation++
    status.value = null
    error.value = null
    loading.value = false
  }

  return { status, loading, error, load, reset }
}
