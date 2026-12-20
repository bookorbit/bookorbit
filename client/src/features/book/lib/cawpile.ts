import { CAWPILE_SCORE_MAX, cawpileStars } from '@bookorbit/types'
import type { BookDetail, CawpileRating, ReadingHistoryItem, ReadingHistoryRatingResponse, SaveCawpileRequest } from '@bookorbit/types'
import { api } from '@/lib/api'
import { formatNumber } from '@/i18n/formatters'
import { metadataScoreColor } from '@/lib/metadata-score-color'

/** Saves a CAWPILE rating, or removes it when `request` is null. Resolves false when the write failed. */
export type CawpilePersist = (request: SaveCawpileRequest | null) => Promise<boolean>

/** What the editor is waiting on: Match saves the scores already stored, to set the stars from them. */
export type CawpileAction = 'save' | 'remove' | 'match'

/**
 * Stars set by hand after the scores were saved keep the scores and win, so the mismatch is worked
 * out from what is shown rather than stored. Half stars and no stars both count.
 */
export function cawpileStarsChangedByHand(cawpile: CawpileRating | null | undefined, stars: number | null | undefined): boolean {
  if (!cawpile) return false
  return stars !== cawpileStars(cawpile.score)
}

/** One decimal, and a plain `10` for a perfect ten. */
export function formatCawpileScore(score: number): string {
  return formatNumber(score, { minimumFractionDigits: score === CAWPILE_SCORE_MAX ? 0 : 1, maximumFractionDigits: 1 })
}

/** A 1-10 score on the app's red-to-green score ramp. */
export function cawpileScoreColor(score: number): string {
  return metadataScoreColor(score * 10)
}

/** The rating a response carries, or `current` when it came from a server that does not send one. */
export function responseCawpile(response: { cawpile?: CawpileRating | null }, current: CawpileRating | null): CawpileRating | null {
  return 'cawpile' in response ? (response.cawpile ?? null) : current
}

/**
 * What a History item takes from a CAWPILE write on its read. Remove keeps the stars: its answer
 * carries the read's own, which is not what History shows on a latest read that borrows its book's stars.
 */
export function historyCawpilePatch(request: SaveCawpileRequest | null, updated: ReadingHistoryRatingResponse): Partial<ReadingHistoryItem> {
  if (!request) return { cawpile: null }
  return { rating: updated.rating, ratingExact: updated.ratingExact ?? null, cawpile: updated.cawpile ?? null }
}

async function send<T>(path: string, request: SaveCawpileRequest | null): Promise<T> {
  const response = await api(
    path,
    request ? { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request) } : { method: 'DELETE' },
  )
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return (await response.json()) as T
}

/** Answers the book detail, as a star click on the book does. */
export function saveBookCawpile(bookId: number, request: SaveCawpileRequest | null): Promise<BookDetail> {
  return send<BookDetail>(`/api/v1/books/${bookId}/cawpile`, request)
}

/** Answers what a star click on the read answers, plus the read's `cawpile`. */
export function saveReadCawpile(attemptId: number, request: SaveCawpileRequest | null): Promise<ReadingHistoryRatingResponse> {
  return send<ReadingHistoryRatingResponse>(`/api/v1/reading-history/${attemptId}/cawpile`, request)
}
