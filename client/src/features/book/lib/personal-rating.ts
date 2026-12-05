import type { BookDetail, UpdatePersonalRatingRequest } from '@bookorbit/types'
import { api } from '@/lib/api'

export async function savePersonalRating(bookId: number, rating: number | null): Promise<BookDetail> {
  const payload: UpdatePersonalRatingRequest = { rating }
  const response = await api(`/api/v1/books/${bookId}/personal-rating`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return (await response.json()) as BookDetail
}
