import { computed, reactive, ref, shallowRef } from 'vue'
import {
  ANNOTATION_IMPORT_MAX_FILE_BYTES,
  type AnnotationImportCandidate,
  type AnnotationImportCheck,
  type AnnotationImportFile,
  type AnnotationImportRequest,
} from '@bookorbit/types'

import { i18n } from '@/i18n'
import { formatBytes } from '@/lib/formatting'
import { ApiError, errorMessage } from '@/lib/api-json'
import { checkImportBook, readImportFile, searchImportBooks } from '../api/annotation-import.api'
import {
  importRowOrder,
  initialChoice,
  resolveImportRow,
  summarizeImport,
  type ImportChoice,
  type ImportFilter,
  type ImportReviewRow,
  type ImportRowStatus,
} from '../lib/import-review'

const CHECKS_AT_ONCE = 2

export type AnnotationImportReview = ReturnType<typeof useAnnotationImportReview>

/** The review of one file: the book each entry goes to, what importing it would do, and the final requests. */
export function useAnnotationImportReview() {
  const { t } = i18n.global
  const step = ref<'file' | 'working' | 'review'>('file')
  const error = ref<string | null>(null)
  const fileName = ref('')
  const file = shallowRef<AnnotationImportFile | null>(null)
  const restore = ref(false)
  const filter = ref<ImportFilter>('all')
  const checked = ref(0)
  const order = shallowRef<number[]>([])
  const choices = reactive(new Map<number, ImportChoice>())
  const checks = reactive(new Map<string, AnnotationImportCheck>())
  const asked = new Map<string, Promise<AnnotationImportCheck>>()
  let controller = new AbortController()

  const entries = computed(() => file.value?.books ?? [])
  /** Entries with a book to look through before the review opens. */
  const toCheck = computed(() => entries.value.filter((entry) => initialChoice(entry) !== null).length)

  const rows = computed<ImportReviewRow[]>(() =>
    entries.value.map((entry, key) => {
      const choice = choices.get(key) ?? null
      const check = choice && choice !== 'skip' ? (checks.get(checkKey(key, choice.bookId)) ?? null) : null
      return resolveImportRow(key, entry, choice, check, restore.value)
    }),
  )
  const counts = computed(() => {
    const result: Record<ImportRowStatus, number> = { need: 0, check: 0, ready: 0, none: 0, skip: 0, pending: 0 }
    for (const row of rows.value) result[row.status] += 1
    return result
  })
  /** The filter picked, or everything once its last row has moved on. */
  const activeFilter = computed<ImportFilter>(() => (filter.value === 'all' || counts.value[filter.value] > 0 ? filter.value : 'all'))
  const shownRows = computed(() => {
    const ordered = order.value.flatMap((key) => rows.value[key] ?? [])
    return activeFilter.value === 'all' ? ordered : ordered.filter((row) => row.status === activeFilter.value)
  })
  const summary = computed(() => summarizeImport(rows.value))
  const totals = computed(() => {
    const chosen = rows.value.flatMap((row) => row.check ?? [])
    return {
      highlights: entries.value.reduce((sum, entry) => sum + entry.rows.length, 0),
      books: entries.value.length,
      present: chosen.reduce((sum, check) => sum + check.present, 0),
      deleted: chosen.reduce((sum, check) => sum + check.deleted, 0),
    }
  })
  const busy = computed(() => counts.value.pending > 0)

  function checkKey(key: number, bookId: number): string {
    return `${key}:${bookId}`
  }

  /** What importing an entry into a book would do, asked once for each pair. */
  function checkBook(key: number, bookId: number): Promise<AnnotationImportCheck> {
    const id = checkKey(key, bookId)
    const running = asked.get(id)
    if (running) return running
    const request = checkImportBook({ bookId, rows: entries.value[key]!.rows.map(({ text, cfi }) => ({ text, cfi })) }, controller.signal)
      .then((check) => {
        checks.set(id, check)
        return check
      })
      .catch((reason: unknown) => {
        asked.delete(id)
        throw reason
      })
    asked.set(id, request)
    return request
  }

  function checkOf(key: number, bookId: number): AnnotationImportCheck | null {
    return checks.get(checkKey(key, bookId)) ?? null
  }

  async function open(source: File) {
    reset()
    if (source.size > ANNOTATION_IMPORT_MAX_FILE_BYTES) {
      error.value = t('annotations.import.tooLarge', { size: formatBytes(ANNOTATION_IMPORT_MAX_FILE_BYTES) })
      return
    }
    const { signal } = controller
    fileName.value = source.name
    step.value = 'working'
    try {
      const read = await readImportFile(source, signal)
      if (signal.aborted) return
      file.value = read
      entries.value.forEach((entry, key) => choices.set(key, initialChoice(entry)))
      await checkAll(signal)
      if (signal.aborted) return
      order.value = importRowOrder(rows.value)
      step.value = 'review'
    } catch (reason) {
      if (signal.aborted) return
      const message = errorMessage(reason, 'annotations.import.readFailed')
      reset()
      error.value = message
    }
  }

  async function checkAll(signal: AbortSignal) {
    const waiting = entries.value.flatMap((entry, key) => {
      const choice = initialChoice(entry)
      return choice && choice !== 'skip' ? [{ key, bookId: choice.bookId }] : []
    })
    const worker = async () => {
      for (let next = waiting.shift(); next && !signal.aborted; next = waiting.shift()) {
        try {
          await checkBook(next.key, next.bookId)
        } catch (reason) {
          // The book was removed, or access to it ended, since the file was read.
          if (!(reason instanceof ApiError && reason.status === 404)) throw reason
          choices.set(next.key, null)
        }
        checked.value += 1
      }
    }
    await Promise.all(Array.from({ length: CHECKS_AT_ONCE }, worker))
  }

  async function choose(key: number, book: AnnotationImportCandidate) {
    choices.set(key, book)
    try {
      await checkBook(key, book.bookId)
    } catch {
      const current = choices.get(key)
      if (current && current !== 'skip' && current.bookId === book.bookId) choices.set(key, null)
    }
  }

  function skip(key: number) {
    choices.set(key, 'skip')
  }

  function searchBooks(query: string, author: string | null, signal: AbortSignal) {
    return searchImportBooks(query, author, signal)
  }

  /** One request for each book that gains something. */
  function requests(): AnnotationImportRequest[] {
    return rows.value.flatMap((row) =>
      row.book && row.fresh > 0 ? [{ bookId: row.book.bookId, rows: row.file.rows, restoreDeleted: restore.value }] : [],
    )
  }

  /** Back to choosing a file. Anything still being looked through is dropped. */
  function reset() {
    controller.abort()
    controller = new AbortController()
    step.value = 'file'
    error.value = null
    fileName.value = ''
    file.value = null
    restore.value = false
    filter.value = 'all'
    checked.value = 0
    order.value = []
    choices.clear()
    checks.clear()
    asked.clear()
  }

  return {
    step,
    error,
    fileName,
    file,
    restore,
    filter,
    activeFilter,
    checked,
    toCheck,
    rows,
    shownRows,
    counts,
    summary,
    totals,
    busy,
    open,
    choose,
    skip,
    checkBook,
    checkOf,
    searchBooks,
    requests,
    reset,
  }
}
