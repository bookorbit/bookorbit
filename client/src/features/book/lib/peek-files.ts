import { isAudioFormat, READER_OPENABLE_FORMATS, type BookFileRef } from '@bookorbit/types'
import type { RouteLocationRaw } from 'vue-router'

type PeekCandidate = Pick<BookFileRef, 'id' | 'format' | 'role'>

/**
 * The files Peek offers, in the order given: the ones the reader opens, with an audiobook's tracks
 * counted once, as its first track, since the player opens the whole audiobook from any of them.
 */
export function peekableFiles<T extends PeekCandidate>(files: readonly T[]): T[] {
  let audioSeen = false
  return files.filter((file) => {
    const format = file.format?.toLowerCase()
    if (format == null || !READER_OPENABLE_FORMATS.has(format)) return false
    if (!isPeekAudio(file)) return true
    if (audioSeen) return false
    audioSeen = true
    return true
  })
}

export function isPeekAudio(file: Pick<BookFileRef, 'format'>): boolean {
  return file.format != null && isAudioFormat(file.format)
}

/** The file a one-click Peek opens: the primary when Peek can open it, otherwise the first it can. */
export function defaultPeekFile<T extends PeekCandidate>(files: readonly T[]): T | null {
  return files.find((file) => file.role === 'primary') ?? files[0] ?? null
}

export function peekLocation(bookId: number, file: Pick<BookFileRef, 'id' | 'format'>): RouteLocationRaw {
  return {
    name: 'reader',
    params: { bookId, fileId: file.id },
    query: { format: file.format ?? 'epub', mode: 'peek' },
  }
}
