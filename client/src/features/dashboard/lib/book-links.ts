import { READER_OPENABLE_FORMATS } from '@bookorbit/types'
import type { RouteLocationRaw } from 'vue-router'

export function bookLocation(bookId: number): RouteLocationRaw {
  return { name: 'book-detail', params: { bookId } }
}

/** The reader on this file, or the book's page for one the reader cannot open. */
export function readLocation({ bookId, fileId, fileFormat }: { bookId: number; fileId: number | null; fileFormat: string | null }): RouteLocationRaw {
  if (fileId === null || fileFormat === null || !READER_OPENABLE_FORMATS.has(fileFormat.toLowerCase())) return bookLocation(bookId)
  return { name: 'reader', params: { bookId, fileId }, query: { format: fileFormat } }
}
