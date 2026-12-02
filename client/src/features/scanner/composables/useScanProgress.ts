import { ref } from 'vue'
import { Socket } from 'socket.io-client'
import { toast } from 'vue-sonner'
import type { CoverRefreshedEvent, CoverRefreshProgressEvent, ScanProgressEvent } from '@bookorbit/types'
import { i18n } from '@/i18n'
import { createAuthenticatedSocket } from '@/lib/socket'
import { useCoverVersions } from '@/features/book/composables/useCoverVersions'

let socket: Socket | null = null
/** While a page announces finished scans itself (the Libraries settings page), the generic toast stays quiet. */
let completionToastClaims = 0
const progressMap = ref<Map<number, ScanProgressEvent>>(new Map())
const coverRefreshMap = ref<Map<number, CoverRefreshProgressEvent>>(new Map())
const subscribedLibraries = new Set<number>()
let closedOnSignOut = false

function getSocket(): Socket {
  if (!socket) {
    socket = createAuthenticatedSocket('/scan', { autoConnect: true })

    socket.on('scan:progress', (event: ScanProgressEvent) => {
      progressMap.value.set(event.libraryId, event)
      progressMap.value = new Map(progressMap.value)
      if (event.status !== 'running') {
        if (event.status === 'completed' && event.added > 0 && completionToastClaims === 0) {
          toast.success(i18n.global.t('scanner.booksAdded', { count: event.added }))
        }
        // Keep the final event for a short time so UI can show completion, then clear.
        setTimeout(() => {
          progressMap.value.delete(event.libraryId)
          progressMap.value = new Map(progressMap.value)
        }, 3000)
      }
    })

    socket.on('cover:refresh:progress', (event: CoverRefreshProgressEvent) => {
      coverRefreshMap.value = new Map(coverRefreshMap.value).set(event.libraryId, event)
      if (event.status === 'completed') {
        setTimeout(() => {
          coverRefreshMap.value.delete(event.libraryId)
          coverRefreshMap.value = new Map(coverRefreshMap.value)
        }, 3000)
      }
    })

    socket.on('cover:refreshed', (event: CoverRefreshedEvent) => {
      const coverVersions = useCoverVersions()
      for (const bookId of event.bookIds) coverVersions.bumpVersion(bookId)
    })

    socket.on('disconnect', () => {
      // Clear stale progress bars but keep subscribedLibraries so we can re-subscribe on reconnect.
      progressMap.value = new Map()
    })

    socket.on('connect', () => {
      // Re-subscribe to all libraries after reconnect (server-side rooms are per-socket).
      for (const id of subscribedLibraries) {
        socket!.emit('subscribe:library', id)
      }
    })
  }
  return socket
}

/** For the app shell: opens the connection, or reopens the one the last sign-out closed. */
export function openScanSocket(): void {
  const current = getSocket()
  if (!closedOnSignOut) return
  closedOnSignOut = false
  current.connect()
}

/**
 * On sign-out. The server files a socket under the reader who opened it, so one left open would keep
 * hearing the last reader's changes and miss the next one's. The same socket is kept for the next
 * session, because the listeners registered on it stay. `getSocket` never reopens it: pages leaving
 * the screen after a sign-out still call it to remove their listeners.
 */
export function disconnectScanSocket(): void {
  if (!socket) return
  closedOnSignOut = true
  subscribedLibraries.clear()
  socket.disconnect()
}

export { getSocket }

/** Takes over the "books added" toast until the returned release is called. */
export function claimScanCompletionToasts(): () => void {
  completionToastClaims += 1
  let released = false
  return () => {
    if (released) return
    released = true
    completionToastClaims -= 1
  }
}

export function useScanProgress() {
  function subscribeLibrary(libraryId: number): void {
    if (subscribedLibraries.has(libraryId)) return
    subscribedLibraries.add(libraryId)
    getSocket().emit('subscribe:library', libraryId)
  }

  function getProgress(libraryId: number): ScanProgressEvent | undefined {
    return progressMap.value.get(libraryId)
  }

  function isScanning(libraryId: number): boolean {
    return progressMap.value.get(libraryId)?.status === 'running'
  }

  function getCoverRefreshProgress(libraryId: number): CoverRefreshProgressEvent | undefined {
    return coverRefreshMap.value.get(libraryId)
  }

  function isRefreshingCovers(libraryId: number): boolean {
    return coverRefreshMap.value.get(libraryId)?.status === 'running'
  }

  return { subscribeLibrary, getProgress, isScanning, progressMap, getCoverRefreshProgress, isRefreshingCovers, coverRefreshMap }
}
