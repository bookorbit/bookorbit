import type { Ref } from 'vue'
import type { BookDetail } from '@bookorbit/types'
import { toast } from 'vue-sonner'
import { useCoverVersions } from '@/features/book/composables/useCoverVersions'
import type { TtsCurrentBook } from '@/features/tts/lib/tts-state'

interface ListenBookOptions {
  bookId: number
  fileId: number
  meta: Readonly<Ref<BookDetail | null>>
  chapterTitle: Readonly<Ref<string>>
  totalSections: Readonly<Ref<number>>
}

/** The open book as the mini player and the lock screen show it. */
export function useListenBook({ bookId, fileId, meta, chapterTitle, totalSections }: ListenBookOptions) {
  const { coverUrl } = useCoverVersions()

  function describe(): TtsCurrentBook | null {
    if (!meta.value) {
      toast.error('Book metadata not loaded yet')
      return null
    }
    return {
      bookId,
      bookFileId: fileId,
      title: meta.value.title ?? chapterTitle.value ?? 'Book',
      author: meta.value.authors?.[0]?.name ?? null,
      coverUrl: meta.value.coverSource ? coverUrl(bookId, 'cover', meta.value.coverVersion, 'audio') : null,
      totalChapters: totalSections.value,
    }
  }

  return { describe }
}
