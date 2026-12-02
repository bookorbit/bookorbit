import { onScopeDispose } from 'vue'
import { useBookEvents } from './useBookEvents'

/**
 * Counting over a whole library can take seconds on a large one. Resting ten times as long as the last
 * read took keeps a scan or a long metadata run from costing the server more than about a tenth of its
 * time, while a small library still follows every edit closely.
 */
const REST_PER_READ = 10
const MIN_REST_MS = 500
const MAX_REST_MS = 60_000

/**
 * Keeps something counted from books true while they change under it: an edit here, in another tab or
 * on a device, a background metadata run, a scan, a move, a delete. Every cause arrives as the same
 * "books changed", so no screen that edits a book has to know what is counted from it. A hidden tab
 * waits until it is looked at.
 *
 * `refresh` must not join a read that was already on its way, and must not reject. `loadedEarlier`
 * says the data outlived an earlier mount and may have fallen behind: reading a book unmounts the app
 * shell, and what it listens to, while the counts stay. Mount this once per kind of data.
 */
export function useRefreshOnBookChanges(refresh: () => Promise<void>, loadedEarlier: boolean): void {
  let stale = false
  let reading = false
  let restUntil = 0
  let timer: ReturnType<typeof setTimeout> | null = null

  function readWhenDue(): void {
    if (!stale || reading || timer || document.visibilityState === 'hidden') return
    timer = setTimeout(read, Math.max(0, restUntil - Date.now()))
  }

  async function read(): Promise<void> {
    timer = null
    if (document.visibilityState === 'hidden') return
    // Cleared before asking: a change that lands while the answer is on its way counts again.
    stale = false
    reading = true
    const startedAt = Date.now()
    await refresh()
    reading = false
    const finishedAt = Date.now()
    restUntil = finishedAt + Math.min(MAX_REST_MS, Math.max(MIN_REST_MS, (finishedAt - startedAt) * REST_PER_READ))
    readWhenDue()
  }

  function markStale(): void {
    stale = true
    readWhenDue()
  }

  const stop = useBookEvents().onBooksChanged(markStale)
  document.addEventListener('visibilitychange', readWhenDue)
  if (loadedEarlier) markStale()

  onScopeDispose(() => {
    stop()
    document.removeEventListener('visibilitychange', readWhenDue)
    if (timer) clearTimeout(timer)
    timer = null
    stale = false
  })
}
