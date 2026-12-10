import type { CoverMedium } from '@bookorbit/types'
import { api } from '@/lib/api'

export async function regenerateCover(bookId: number, medium?: CoverMedium | null): Promise<boolean> {
  const query = new URLSearchParams({ replaceCustom: 'true' })
  if (medium) query.set('medium', medium)
  const response = await api(`/api/v1/books/${bookId}/re-extract-cover?${query}`, { method: 'POST' })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const { updated } = await response.json()
  if (updated !== 0 && updated !== 1) throw new Error('Invalid cover regeneration result')
  return updated === 1
}
