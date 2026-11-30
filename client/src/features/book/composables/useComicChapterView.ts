import { ref, watch, type Ref } from 'vue'
import type { ComicChapterView, ComicChapterViewPreferences } from '@bookorbit/types'
import { api } from '@/lib/api'

const ENDPOINT = '/api/v1/user-preferences/comic-chapter-views'

/**
 * The chapter view the signed-in user picked for a series, saved on the account so it follows them
 * across devices. Starts on the grid, and a pick made before the saved one arrives wins.
 */
export function useComicChapterView(key: Ref<string>) {
  const view = ref<ComicChapterView>('grid')
  let picked = false

  async function load(forKey: string): Promise<void> {
    try {
      const response = await api(ENDPOINT)
      if (!response.ok) return
      const body = (await response.json()) as { settings?: Partial<ComicChapterViewPreferences> }
      const stored = body.settings?.views?.[forKey]
      if (!picked && forKey === key.value && (stored === 'grid' || stored === 'list')) view.value = stored
    } catch {
      // Without a saved view the grid stays, which is the default anyway.
    }
  }

  async function setView(next: ComicChapterView): Promise<void> {
    picked = true
    view.value = next
    try {
      await api(ENDPOINT, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ settings: { views: { [key.value]: next } } satisfies ComicChapterViewPreferences }),
      })
    } catch {
      // The view still changes here; it is only not remembered.
    }
  }

  watch(
    key,
    (next) => {
      picked = false
      view.value = 'grid'
      void load(next)
    },
    { immediate: true },
  )

  return { view, setView }
}
