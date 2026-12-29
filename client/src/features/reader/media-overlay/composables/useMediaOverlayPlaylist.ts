import type { EpubMediaOverlayPlaylist } from '@bookorbit/types'
import { shallowRef } from 'vue'
import { api } from '@/lib/api'

export function useMediaOverlayPlaylist(bookId: number, fileId: number) {
  const allowsNarration = shallowRef<boolean | null>(null)
  let request: Promise<EpubMediaOverlayPlaylist | null> | null = null

  async function fetchPlaylist(): Promise<EpubMediaOverlayPlaylist | null> {
    try {
      const response = await api(`/api/v1/epub/${bookId}/media-overlay?fileId=${fileId}`)
      if (response.ok) {
        const playlist = (await response.json()) as EpubMediaOverlayPlaylist
        allowsNarration.value = playlist.items.length > 0 && playlist.resources.some(({ size }) => size > 0)
        return playlist
      }
    } catch {
      // The reader can still try the overlay detected by Foliate when the playlist cannot be loaded.
    }
    allowsNarration.value = true
    return null
  }

  function load(): Promise<EpubMediaOverlayPlaylist | null> {
    request ??= fetchPlaylist()
    return request
  }

  return { allowsNarration, load }
}
