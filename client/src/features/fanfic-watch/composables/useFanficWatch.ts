import { computed, ref, watch, type Ref } from 'vue'
import type { BookDetail, FanficWatch, FanficWatchUpsertRequest } from '@bookorbit/types'
import { apiJson } from '@/lib/api-json'

function isLinkField(field: { key: string; label: string; type: string; value: unknown }): boolean {
  if (field.type !== 'url' || typeof field.value !== 'string' || !field.value.trim()) return false
  const key = field.key.trim().toLowerCase()
  const label = field.label.trim().toLowerCase()
  return key === 'link' || label === 'link'
}

export function useFanficWatch(book: Ref<BookDetail>) {
  const watchState = ref<FanficWatch | null>(book.value.fanficWatch ?? null)
  const saving = ref(false)
  const pulling = ref(false)
  const dismissing = ref(false)
  const error = ref<string | null>(null)

  watch(
    () => book.value.fanficWatch,
    (value) => {
      watchState.value = value ?? null
    },
  )

  const linkUrl = computed(() => {
    const field = book.value.customMetadata.find(isLinkField)
    return typeof field?.value === 'string' ? field.value.trim() : null
  })

  const canWatch = computed(() => linkUrl.value != null)
  const enabled = computed(() => watchState.value?.enabled === true)
  const updateAvailable = computed(() => watchState.value?.updateAvailable === true)
  const pullUnsupported = computed(() => watchState.value?.pullUnsupported === true)
  const pullPending = computed(() => watchState.value?.pullRequestedAt != null)

  async function setEnabled(next: boolean) {
    if (!canWatch.value || saving.value) return
    saving.value = true
    error.value = null
    try {
      const body: FanficWatchUpsertRequest = { enabled: next }
      watchState.value = await apiJson<FanficWatch>(
        `/api/v1/books/${book.value.id}/fanfic-watch`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
        'fanficWatch.upsertFailed',
      )
    } catch (err) {
      error.value = err instanceof Error ? err.message : 'Failed to update watch'
      throw err
    } finally {
      saving.value = false
    }
  }

  async function requestPull() {
    if (!enabled.value || pulling.value || pullUnsupported.value) return
    pulling.value = true
    error.value = null
    try {
      const result = await apiJson<{ watch: FanficWatch }>(
        `/api/v1/books/${book.value.id}/fanfic-watch/pull`,
        { method: 'POST' },
        'fanficWatch.pullFailed',
      )
      watchState.value = result.watch
    } catch (err) {
      error.value = err instanceof Error ? err.message : 'Failed to request pull'
      throw err
    } finally {
      pulling.value = false
    }
  }

  async function dismissUpdate() {
    if (!updateAvailable.value || dismissing.value) return
    dismissing.value = true
    error.value = null
    try {
      watchState.value = await apiJson<FanficWatch>(
        `/api/v1/books/${book.value.id}/fanfic-watch/dismiss`,
        { method: 'POST' },
        'fanficWatch.dismissFailed',
      )
    } catch (err) {
      error.value = err instanceof Error ? err.message : 'Failed to dismiss update'
      throw err
    } finally {
      dismissing.value = false
    }
  }

  return {
    watchState,
    linkUrl,
    canWatch,
    enabled,
    updateAvailable,
    pullUnsupported,
    pullPending,
    saving,
    pulling,
    dismissing,
    error,
    setEnabled,
    requestPull,
    dismissUpdate,
  }
}
