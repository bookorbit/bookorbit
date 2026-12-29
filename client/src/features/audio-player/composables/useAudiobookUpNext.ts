import { computed, ref } from 'vue'
import type { AddAudiobookUpNextItem, AudiobookUpNext, AudiobookUpNextItem, ReplaceAudiobookUpNext } from '@bookorbit/types'
import { api } from '@/lib/api'

const BASE = '/api/v1/audiobooks/up-next'

const items = ref<AudiobookUpNextItem[]>([])
const loaded = ref(false)
const busy = ref(false)
let loading: Promise<void> | null = null

function adopt(data: AudiobookUpNext | null) {
  items.value = data?.items ?? []
  loaded.value = true
}

async function send(path: string, init: Pick<RequestInit, 'method' | 'body'>): Promise<boolean> {
  busy.value = true
  try {
    const res = await api(path, { ...init, headers: { 'Content-Type': 'application/json' } })
    if (!res.ok) return false
    adopt((await res.json()) as AudiobookUpNext)
    return true
  } catch {
    return false
  } finally {
    busy.value = false
  }
}

/**
 * The account's Up Next queue, kept on the server so the web app and the iOS app share it. One
 * module-level copy: the player, the dock and every book menu read the same list.
 */
export function useAudiobookUpNext() {
  async function load(force = false): Promise<void> {
    if (loaded.value && !force) return
    if (loading) return loading
    loading = (async () => {
      try {
        const res = await api(BASE)
        if (res.ok) adopt((await res.json()) as AudiobookUpNext)
        else loaded.value = true
      } catch {
        // The queue stays as last seen; the player still continues the series without it.
      } finally {
        loading = null
      }
    })()
    return loading
  }

  function has(bookId: number): boolean {
    return items.value.some((item) => item.bookId === bookId)
  }

  function add(bookId: number, placement: AddAudiobookUpNextItem['placement'] = 'last'): Promise<boolean> {
    return send(`${BASE}/items`, { method: 'POST', body: JSON.stringify({ bookId, placement } satisfies AddAudiobookUpNextItem) })
  }

  function remove(bookId: number): Promise<boolean> {
    return send(`${BASE}/items/${bookId}`, { method: 'DELETE' })
  }

  function replace(bookIds: number[]): Promise<boolean> {
    return send(BASE, { method: 'PUT', body: JSON.stringify({ bookIds } satisfies ReplaceAudiobookUpNext) })
  }

  function move(bookId: number, toIndex: number): Promise<boolean> {
    const ids = items.value.map((item) => item.bookId).filter((id) => id !== bookId)
    const target = Math.max(0, Math.min(toIndex, ids.length))
    ids.splice(target, 0, bookId)
    return replace(ids)
  }

  function reset() {
    items.value = []
    loaded.value = false
  }

  return {
    items,
    loaded,
    busy,
    count: computed(() => items.value.length),
    load,
    has,
    add,
    remove,
    replace,
    move,
    reset,
  }
}
