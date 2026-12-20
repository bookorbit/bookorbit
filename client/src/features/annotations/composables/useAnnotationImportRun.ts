import { readonly, ref } from 'vue'
import { toast } from 'vue-sonner'
import type { AnnotationImportRequest } from '@bookorbit/types'

import { i18n } from '@/i18n'
import { formatNumber } from '@/i18n/formatters'
import { importBookHighlights } from '../api/annotation-import.api'

const { t } = i18n.global

/** Kept outside any page, so an import goes on while the reader moves around the app. */
const running = ref(false)
const finished = ref(0)
const reviewAsked = ref(0)

/** Opens the imported highlights that have no certain place. The page already showing them filters itself instead. */
async function openReview() {
  const { default: router } = await import('@/router')
  if (router.currentRoute.value.name === 'annotations') reviewAsked.value += 1
  else await router.push({ name: 'annotations', query: { review: '1', origin: 'import' } })
}

async function run(requests: AnnotationImportRequest[]): Promise<void> {
  if (running.value || requests.length === 0) return
  running.value = true
  const progress = (done: number) => ({
    description: t('annotations.import.runningOf', { done: formatNumber(done), total: formatNumber(requests.length) }),
  })
  const id = toast.loading(t('annotations.import.running'), progress(0))
  const total = { highlights: 0, books: 0, unplaced: 0 }
  try {
    for (const [done, request] of requests.entries()) {
      if (done > 0) toast.loading(t('annotations.import.running'), { id, ...progress(done) })
      const result = await importBookHighlights(request)
      const gained = result.added + result.restored
      total.highlights += gained
      total.books += gained > 0 ? 1 : 0
      total.unplaced += result.unplaced
    }
    const sentences = [
      ...(total.highlights > 0 ? [t('annotations.import.doneBooks', { count: total.books })] : []),
      ...(total.unplaced > 0 ? [t('annotations.import.withoutPlace', { count: total.unplaced })] : []),
    ]
    toast.success(t('annotations.import.done', { count: total.highlights }), {
      id,
      description: sentences.join(' '),
      ...(total.unplaced > 0 && { action: { label: t('annotations.import.reviewThem'), onClick: openReview }, duration: 12_000 }),
    })
  } catch {
    toast.error(t('annotations.import.stopped', { count: total.highlights }), {
      id,
      description: t('annotations.import.stoppedHint'),
      duration: 12_000,
    })
  } finally {
    running.value = false
    finished.value += 1
  }
}

/** Imports the reviewed books one after another, with one message that follows along and then says how it went. */
export function useAnnotationImportRun() {
  return { running: readonly(running), finished: readonly(finished), reviewAsked: readonly(reviewAsked), run }
}
