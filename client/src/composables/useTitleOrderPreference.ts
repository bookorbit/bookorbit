import { computed, ref } from 'vue'
import { DEFAULT_TITLE_ORDER_MODE, TITLE_ORDER_MODES, type TitleOrderMode, type TitleOrderPreferences } from '@bookorbit/types'
import { api } from '@/lib/api'

const ENDPOINT = '/api/v1/user-preferences/title-order'

const mode = ref<TitleOrderMode>(DEFAULT_TITLE_ORDER_MODE)
const loaded = ref(false)
const loading = ref(false)
const saving = ref(false)
const epoch = ref(0)

let inFlightLoad: Promise<boolean> | null = null

/**
 * Counts saved mode changes. The server applies the mode to every listing it orders, so the page
 * never sends it; what a listing has to know is that the order it holds is stale. Listings and
 * their jump rails put this in their query identity and start over from page 0 when it moves.
 */
export const titleOrderEpoch = computed(() => epoch.value)

function normalizeMode(value: unknown): TitleOrderMode {
  return TITLE_ORDER_MODES.includes(value as TitleOrderMode) ? (value as TitleOrderMode) : DEFAULT_TITLE_ORDER_MODE
}

async function fetchMode(): Promise<boolean> {
  loading.value = true
  try {
    const response = await api(ENDPOINT)
    if (!response.ok) return false
    const body = (await response.json()) as { settings?: Partial<TitleOrderPreferences> }
    // A save under way already holds the newer choice.
    if (!saving.value) mode.value = normalizeMode(body.settings?.mode)
    loaded.value = true
    return true
  } catch {
    return false
  } finally {
    loading.value = false
  }
}

/** The signed-in reader's Title order: Library Order or Original Title Order. Personal, and never rewrites shared metadata. */
export function useTitleOrderPreference() {
  /** Reads the saved mode. Always asks the server, so a different account signing in on this tab never inherits the last one's. */
  function load(): Promise<boolean> {
    inFlightLoad ??= fetchMode().finally(() => {
      inFlightLoad = null
    })
    return inFlightLoad
  }

  /** Saves the mode, then makes every listing read its order again. A refused save leaves the mode and the listings as they were. */
  async function setMode(next: TitleOrderMode): Promise<boolean> {
    if (saving.value) return false
    if (next === mode.value) return true

    const previous = mode.value
    mode.value = next
    saving.value = true
    try {
      const response = await api(ENDPOINT, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ settings: { mode: next } satisfies TitleOrderPreferences }),
      })
      if (!response.ok) {
        mode.value = previous
        return false
      }
      epoch.value += 1
      return true
    } catch {
      mode.value = previous
      return false
    } finally {
      saving.value = false
    }
  }

  return { mode, loaded, loading, saving, epoch: titleOrderEpoch, load, setMode }
}
