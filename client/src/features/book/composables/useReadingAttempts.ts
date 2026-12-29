import { computed, reactive, ref, watch, type Ref } from 'vue'
import type { ReadingAttempt, ReadingAttemptListResponse, ReadingAttemptOutcome, SaveCawpileRequest, UserBookStatus } from '@bookorbit/types'
import { api } from '@/lib/api'
import { compareReadingOrder } from '@/features/book/lib/reading-attempt-order'
import { responseCawpile, saveReadCawpile } from '@/features/book/lib/cawpile'
import { updateReadRating } from '@/features/reading-history/api/reading-history.api'

export type ReadingAttemptDraft = {
  startedOn: string | null
  endedOn: string | null
  outcome: ReadingAttemptOutcome | null
}

const PAGE_SIZE = 50

/**
 * Reading attempts for one book. The ledger and the attempts card both need the same list -
 * the ledger to mark where an attempt began between two sessions - so it is loaded once here
 * rather than fetched by each panel.
 */
export function useReadingAttempts(bookIdRef: Ref<number>) {
  const attempts = ref<ReadingAttempt[]>([])
  const total = ref(0)
  const loading = ref(false)
  const saving = ref(false)
  const error = ref<string | null>(null)
  /** Reads with a rating write in flight: stars and CAWPILE set the same rating, so one waits for the other. */
  const ratingBusyIds = reactive(new Set<number>())

  const byId = computed(() => new Map(attempts.value.map((attempt) => [attempt.id, attempt])))
  /** Oldest first, so "attempt 2" means the second one the reader started. */
  const ordinalById = computed(() => {
    const ordered = [...attempts.value].sort(compareReadingOrder)
    return new Map(ordered.map((attempt, index) => [attempt.id, index + 1]))
  })

  /** `silent` keeps `loading` down so a revalidation behind rendered rows cannot skeleton them. */
  async function load(opts?: { silent?: boolean }) {
    const bookId = bookIdRef.value
    if (!opts?.silent) loading.value = true
    error.value = null
    try {
      const res = await api(`/api/v1/books/${bookId}/reading-attempts?page=1&pageSize=${PAGE_SIZE}`)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const data = (await res.json()) as ReadingAttemptListResponse
      if (bookId !== bookIdRef.value) return
      attempts.value = data.items
      total.value = data.total
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : 'Failed to load reading history'
    } finally {
      loading.value = false
    }
  }

  async function save(draft: ReadingAttemptDraft, attemptId: number | null) {
    const bookId = bookIdRef.value
    saving.value = true
    error.value = null
    try {
      const path = attemptId ? `/api/v1/books/${bookId}/reading-attempts/${attemptId}` : `/api/v1/books/${bookId}/reading-attempts`
      const res = await api(path, {
        method: attemptId ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(draft),
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      await load()
      return true
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : 'Failed to save reading attempt'
      return false
    } finally {
      saving.value = false
    }
  }

  async function startReread(resetProgress: boolean): Promise<UserBookStatus | null> {
    const bookId = bookIdRef.value
    saving.value = true
    error.value = null
    try {
      const res = await api(`/api/v1/books/${bookId}/reading-attempts/start-reread`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ resetProgress }),
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const readStatus = (await res.json()) as UserBookStatus
      await load()
      return readStatus
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : 'Failed to start reread'
      return null
    } finally {
      saving.value = false
    }
  }

  async function remove(attemptId: number) {
    const bookId = bookIdRef.value
    error.value = null
    const res = await api(`/api/v1/books/${bookId}/reading-attempts/${attemptId}`, { method: 'DELETE' })
    if (!res.ok) {
      error.value = 'Failed to delete reading attempt'
      return false
    }
    await load()
    return true
  }

  /** Merges a read with the one before it. The list is loaded again even when that fails: a refusal means it was out of date. */
  async function merge(attemptId: number, previousAttemptId: number): Promise<boolean> {
    saving.value = true
    try {
      const res = await api(`/api/v1/books/${bookIdRef.value}/reading-attempts/${attemptId}/merge`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ previousAttemptId }),
      })
      return res.ok
    } catch {
      return false
    } finally {
      await load({ silent: true })
      saving.value = false
    }
  }

  /**
   * Rates one finished read. Resolves true when it was the book's latest finish, so the book's
   * own rating changed with it, and null when the rating could not be saved.
   */
  async function rate(attemptId: number, rating: number | null): Promise<boolean | null> {
    const index = attempts.value.findIndex((attempt) => attempt.id === attemptId)
    if (index === -1) return null
    const previous = attempts.value[index]!
    attempts.value[index] = { ...previous, rating: rating === null ? null : Math.round(rating), ratingExact: rating }
    ratingBusyIds.add(attemptId)
    try {
      const updated = await updateReadRating(attemptId, rating)
      const current = attempts.value.findIndex((attempt) => attempt.id === attemptId)
      if (current !== -1) {
        const attempt = attempts.value[current]!
        attempts.value[current] = {
          ...attempt,
          rating: updated.rating,
          ratingExact: updated.ratingExact ?? null,
          cawpile: responseCawpile(updated, attempt.cawpile ?? null),
        }
      }
      return updated.bookRatingChanged
    } catch {
      const current = attempts.value.findIndex((attempt) => attempt.id === attemptId)
      if (current !== -1) attempts.value[current] = { ...attempts.value[current]!, rating: previous.rating, ratingExact: previous.ratingExact }
      return null
    } finally {
      ratingBusyIds.delete(attemptId)
    }
  }

  /**
   * Saves one read's CAWPILE scores, or removes them when `request` is null. The server sets the
   * read's stars from them, so this resolves like `rate`: true when the book's own rating changed too.
   */
  async function saveCawpile(attemptId: number, request: SaveCawpileRequest | null): Promise<boolean | null> {
    if (ratingBusyIds.has(attemptId)) return null
    ratingBusyIds.add(attemptId)
    try {
      const updated = await saveReadCawpile(attemptId, request)
      const current = attempts.value.findIndex((attempt) => attempt.id === attemptId)
      if (current !== -1) {
        attempts.value[current] = {
          ...attempts.value[current]!,
          rating: updated.rating,
          ratingExact: updated.ratingExact ?? null,
          cawpile: updated.cawpile ?? null,
        }
      }
      return updated.bookRatingChanged
    } catch {
      return null
    } finally {
      ratingBusyIds.delete(attemptId)
    }
  }

  watch(bookIdRef, () => void load(), { immediate: true })

  return { attempts, total, loading, saving, error, ratingBusyIds, byId, ordinalById, load, save, startReread, remove, merge, rate, saveCawpile }
}
