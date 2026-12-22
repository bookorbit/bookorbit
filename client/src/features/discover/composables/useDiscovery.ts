import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue'
import { Permission, type DiscoverySource, type DiscoveryStatus, type DiscoverResponse, type DiscoverSuggestion } from '@bookorbit/types'
import { useAuth } from '@/features/auth/composables/useAuth'
import { usePermissions } from '@/features/auth/composables/usePermissions'
import { api } from '@/lib/api'
import { mergePages } from '../lib/merge'
import { forgetDiscoveryMarks, useDiscoveryMarks } from './useDiscoveryMarks'

const status = shallowRef<DiscoveryStatus | null>(null)
let statusFor: number | null = null
/** The request in flight, so a second surface waits for it instead of asking again. */
let statusRequest: symbol | null = null

/** One status request at a time, shared by every surface and the sidebar. */
function loadStatus(id: number | null, refresh: boolean) {
  if (id !== statusFor) {
    status.value = null
    statusFor = id
    statusRequest = null
  } else if (!refresh && (status.value || statusRequest)) return
  if (!id || statusRequest) return
  const request = Symbol('discover-status')
  statusRequest = request
  void (async () => {
    try {
      const response = await api('/api/v1/discover/status')
      const next: DiscoveryStatus | null = response.ok ? await response.json() : null
      if (statusFor === id) status.value = next
    } catch {
      // An unavailable discovery endpoint leaves local shelves usable.
    } finally {
      if (statusRequest === request) statusRequest = null
    }
  })()
}

/**
 * What the server allows this reader, kept once for the whole app. A Discover surface asks again
 * when it opens so an admin's change shows up; the sidebar only asks when nothing is known yet.
 */
export function useDiscoveryStatus(refresh = true) {
  const { user } = useAuth()
  const { hasPermission } = usePermissions()
  watch(
    () => (user.value && hasPermission(Permission.DiscoverExternal) ? user.value.id : null),
    (id) => loadStatus(id, refresh),
    { immediate: true },
  )
  return status
}

/** Asks again for a surface that was kept rather than opened. */
export function refreshDiscoveryStatus() {
  loadStatus(statusFor, true)
}

/** The sites a lookup may contact, as the last status check reported them. */
export function useDiscoverySources() {
  return computed<DiscoverySource[]>(() => status.value?.sources ?? [])
}

export function useDiscoveryAccess(surface: 'book' | 'dashboard' | 'page', refresh = true) {
  const current = useDiscoveryStatus(refresh)
  return computed(() => current.value?.enabled === true && (surface === 'page' || current.value[surface] === true))
}

function useDiscoverySettings() {
  const { user } = useAuth()
  const acknowledged = computed(() => user.value?.settings?.discoveryAcknowledged === true)

  async function acknowledge() {
    const settings = { discoveryAcknowledged: true }
    const id = user.value?.id
    if (!id) throw new Error('Missing reader')
    const response = await api('/api/v1/users/me/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ settings }),
    })
    if (!response.ok || user.value?.id !== id) throw new Error('Failed to update discovery settings')
    user.value = { ...user.value, settings: { ...user.value.settings, ...settings } }
  }

  return { acknowledged, acknowledge }
}

interface RememberedShelf {
  entries: DiscoverSuggestion[]
  outcome: DiscoverResponse['outcome']
  partial: boolean
  cursor?: string
}

/** Shelves shown earlier in this session, so coming back to a page never needs another click. */
const remembered = new Map<string, RememberedShelf>()
const REMEMBERED_SHELVES = 8

export function forgetDiscoveryShelves() {
  remembered.clear()
  forgetDiscoveryMarks()
  status.value = null
  statusFor = null
  statusRequest = null
}

/** `capped` keeps a shelf varied: 20 cards, at most three found through any one book. A full page shows everything. */
export function useDiscovery(path: string, { capped = !path.startsWith('books/') }: { capped?: boolean } = {}) {
  const { user } = useAuth()
  const { isShown, hide: dismiss } = useDiscoveryMarks()
  const { acknowledged, acknowledge } = useDiscoverySettings()
  const sources = useDiscoverySources()
  // The sites are part of the key: answers from a site an admin has since turned off are never shown.
  const memoryKey = [user.value?.id, path, sources.value.join(',')].join('|')
  const saved = remembered.get(memoryKey)
  const asking = ref(false)
  const loading = ref(false)
  const outcome = ref<DiscoverResponse['outcome'] | undefined>(saved?.outcome)
  const partial = ref(saved?.partial ?? false)
  const cursor = ref<string | undefined>(saved?.cursor)
  const cooling = ref(false)
  const entries = shallowRef<DiscoverSuggestion[]>(saved?.entries ?? [])
  const restored = !!saved
  let request: AbortController | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const visible = computed(() => entries.value.filter(isShown))
  const suggestions = computed(() => {
    if (!capped) return visible.value
    const counts = new Map<number, number>()
    return visible.value
      .filter((item) => {
        const reason = item.reasons[0]
        if (!reason || item.reasons.length > 1) return true
        const count = counts.get(reason.bookId) ?? 0
        counts.set(reason.bookId, count + 1)
        return count < 3
      })
      .slice(0, 20)
  })

  watch([visible, outcome, cursor], () => {
    if (!outcome.value) return
    remembered.delete(memoryKey)
    // A failure is worth another try on the next visit, so it is never kept on its own.
    if (outcome.value === 'unavailable' && !entries.value.length) return
    remembered.set(memoryKey, {
      entries: visible.value,
      outcome: outcome.value,
      partial: partial.value,
      cursor: cursor.value,
    })
    if (remembered.size > REMEMBERED_SHELVES) remembered.delete(remembered.keys().next().value!)
  })

  function reset() {
    entries.value = []
    outcome.value = undefined
    partial.value = false
    cursor.value = undefined
    remembered.delete(memoryKey)
  }

  /** `cachedOnly` shows what the server already saved and never reaches a site; with nothing saved the shelf waits for a click. */
  async function load(next?: string, cachedOnly = false) {
    if (loading.value || cooling.value) return
    const controller = new AbortController()
    request = controller
    loading.value = true
    let stale = false
    try {
      if (!cachedOnly && !acknowledged.value) await acknowledge()
      if (controller.signal.aborted) return
      asking.value = false
      const query = new URLSearchParams()
      if (next) query.set('cursor', next)
      if (cachedOnly) query.set('cached', 'true')
      const search = query.size ? (path.includes('?') ? '&' : '?') + query.toString() : ''
      const response = await api('/api/v1/discover/' + path + search, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]) })
      if (!response.ok) {
        // A page kept from earlier in the session can outlive its seeds; start the list again instead.
        if (response.status === 409 && next) {
          stale = true
          reset()
          return
        }
        if ([401, 403, 404, 409].includes(response.status)) {
          entries.value = []
          cursor.value = undefined
        }
        throw new Error('Discovery failed')
      }
      const data = (await response.json()) as DiscoverResponse
      if (controller.signal.aborted) return
      if (cachedOnly && !next && !data.suggestions.length) {
        reset()
        return
      }
      entries.value = mergePages(next ? entries.value : [], data.suggestions)
      outcome.value = data.outcome
      partial.value = data.partial
      cursor.value = data.nextCursor
      if (data.retryAfterSeconds) {
        cooling.value = true
        timer = setTimeout(
          () => {
            cooling.value = false
          },
          Math.min(2147483647, data.retryAfterSeconds * 1000),
        )
      }
    } catch {
      if (controller.signal.aborted) return
      asking.value = false
      if (cachedOnly && !entries.value.length) reset()
      else {
        outcome.value = 'unavailable'
        partial.value = entries.value.length > 0
      }
    } finally {
      if (!controller.signal.aborted) {
        loading.value = false
        if (stale) void load()
      }
    }
  }

  function start() {
    if (!acknowledged.value) asking.value = true
    else void load()
  }
  function confirm() {
    void load()
  }
  function cancel() {
    asking.value = false
  }
  function more() {
    if (cursor.value) return load(cursor.value)
  }
  /** Opening a shelf: what this session already showed, else the server's saved answers, never a site. */
  function resume() {
    if (!restored && acknowledged.value) void load(undefined, true)
  }

  onScopeDispose(() => {
    request?.abort()
    clearTimeout(timer)
  })
  return { suggestions, dismiss, asking, loading, outcome, partial, cursor, cooling, restored, start, confirm, cancel, more, resume }
}
