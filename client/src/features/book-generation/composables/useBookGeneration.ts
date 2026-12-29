import { onDeactivated, onScopeDispose, ref, shallowRef } from 'vue'
import type { BookGenerationKind, BookGenerationRun, ReadAloudGranularity, ReadAloudOutput, StoryGuideBatchPreview } from '@bookorbit/types'
import { api } from '@/lib/api'
import { menuOpenerOf } from '@/lib/menu-opener'

const BASE = '/api/v1/books/generation'

export interface BookGenerationSelection {
  kind: BookGenerationKind
  bookIds: number[]
  opener: HTMLElement | null
}

export function useBookGenerationSelection(getIds: () => Iterable<number>) {
  const selection = shallowRef<BookGenerationSelection | null>(null)

  function open(kind: BookGenerationKind, event: Event) {
    const bookIds = [...getIds()]
    if (bookIds.length === 0) return
    const item = event.currentTarget instanceof Element ? event.currentTarget : null
    selection.value = { kind, bookIds, opener: menuOpenerOf(item) }
  }

  function close() {
    selection.value = null
  }

  onDeactivated(close)

  return { selection, open, close }
}

export function useBookGenerationRun(selection?: BookGenerationSelection, initialRunId?: string) {
  const run = shallowRef<BookGenerationRun | null>(null)
  const preview = shallowRef<StoryGuideBatchPreview | null>(null)
  const submitting = ref(false)
  const error = ref<'queue' | 'limit' | 'refresh' | 'access' | 'missing' | 'invalid' | null>(null)
  const abort = new AbortController()
  let runId = initialRunId
  let timer: ReturnType<typeof setTimeout> | undefined

  onScopeDispose(() => {
    abort.abort()
    clearTimeout(timer)
  })

  async function refresh() {
    if (!runId) return
    error.value = null
    try {
      const response = await api(`${BASE}/${runId}`, { signal: abort.signal })
      if (!response.ok) throw new Error()
      run.value = (await response.json()) as BookGenerationRun
      if (!abort.signal.aborted && (run.value.status === 'queued' || run.value.status === 'running')) {
        timer = setTimeout(() => void refresh(), 2000)
      }
    } catch {
      if (!abort.signal.aborted) error.value = 'refresh'
    }
  }

  async function loadPreview() {
    if (selection?.kind !== 'book-story-guide') return
    try {
      const response = await api(`${BASE}/story-guides/preview`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bookIds: selection.bookIds }),
        signal: abort.signal,
      })
      if (response.ok) preview.value = (await response.json()) as StoryGuideBatchPreview
    } catch {
      // Preview is advisory. Preparing the run performs the authoritative checks.
    }
  }

  async function queue(
    options: { language?: string; fallbackLanguage?: string | null; granularity?: ReadAloudGranularity; output?: ReadAloudOutput } = {},
  ) {
    if (!selection || submitting.value || runId) return
    submitting.value = true
    error.value = null
    try {
      const path = selection.kind === 'book-read-aloud' ? 'read-aloud' : 'story-guides'
      const response = await api(`${BASE}/${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bookIds: selection.bookIds, ...options }),
        signal: abort.signal,
      })
      if (response.status === 429) {
        error.value = 'limit'
        return
      }
      if (response.status === 401 || response.status === 403) {
        error.value = 'access'
        return
      }
      if (response.status === 404) {
        error.value = 'missing'
        return
      }
      if (response.status === 400) {
        error.value = 'invalid'
        return
      }
      if (!response.ok) throw new Error()
      run.value = (await response.json()) as BookGenerationRun
      runId = run.value.id
      if (!abort.signal.aborted) void refresh()
    } catch {
      if (!abort.signal.aborted) error.value = 'queue'
    } finally {
      submitting.value = false
    }
  }

  if (initialRunId) void refresh()

  return { run, preview, submitting, error, queue, refresh, loadPreview }
}
