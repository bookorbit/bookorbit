import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CawpileRating } from '@bookorbit/types'
import { setI18nLocale } from '@/i18n'
import { api } from '@/lib/api'
import { cawpileStarsChangedByHand, formatCawpileScore, historyCawpilePatch, responseCawpile, saveBookCawpile, saveReadCawpile } from '../cawpile'

vi.mock('@/lib/api', () => ({ api: vi.fn<typeof api>() }))

const scored: CawpileRating = { variant: 'fiction', scores: { c: 9, a: 8, w: 9, p: 7, i: 8, l: 8, e: 10 }, score: 8.4 }

beforeEach(async () => {
  vi.mocked(api).mockReset()
  await setI18nLocale('en')
})

afterEach(async () => {
  await setI18nLocale('en')
})

describe('cawpileStarsChangedByHand', () => {
  it('is false without scores, whatever the stars', () => {
    expect(cawpileStarsChangedByHand(null, 3)).toBe(false)
    expect(cawpileStarsChangedByHand(undefined, null)).toBe(false)
  })

  it('is false while the stars are the ones the score gives', () => {
    expect(cawpileStarsChangedByHand(scored, 4)).toBe(false)
  })

  it('counts other whole stars, half stars and no stars as changed by hand', () => {
    expect(cawpileStarsChangedByHand(scored, 5)).toBe(true)
    expect(cawpileStarsChangedByHand(scored, 4.5)).toBe(true)
    expect(cawpileStarsChangedByHand(scored, null)).toBe(true)
  })

  it('takes the half stars a score gives as its own, and the old chart stars as set by hand', () => {
    const nine: CawpileRating = { variant: 'fiction', scores: { c: 9, a: 9, w: 9, p: 9, i: 9, l: 9, e: 9 }, score: 9 }
    expect(cawpileStarsChangedByHand(nine, 4.5)).toBe(false)
    expect(cawpileStarsChangedByHand(nine, 5)).toBe(true)
  })
})

describe('formatCawpileScore', () => {
  it('shows one decimal, and a plain 10 for a perfect ten', () => {
    expect(formatCawpileScore(8.4)).toBe('8.4')
    expect(formatCawpileScore(7)).toBe('7.0')
    expect(formatCawpileScore(10)).toBe('10')
  })

  it('follows the active locale', async () => {
    await setI18nLocale('nl')
    expect(formatCawpileScore(8.4)).toBe('8,4')
  })
})

describe('responseCawpile', () => {
  it('takes the rating a newer server sends, including none', () => {
    expect(responseCawpile({ cawpile: scored }, null)).toEqual(scored)
    expect(responseCawpile({ cawpile: null }, scored)).toBeNull()
  })

  it('keeps the current rating when an older server leaves the field out', () => {
    expect(responseCawpile({}, scored)).toBe(scored)
  })
})

describe('historyCawpilePatch', () => {
  it('takes the stars and scores a save answers', () => {
    expect(historyCawpilePatch({ variant: 'fiction', scores: scored.scores }, { rating: 4, bookRatingChanged: true, cawpile: scored })).toEqual({
      rating: 4,
      ratingExact: null,
      cawpile: scored,
    })
  })

  it('keeps the stars a latest read borrows from its book when its scores are removed', () => {
    const shown = { rating: 4, ratingExact: null, cawpile: scored }

    const after = { ...shown, ...historyCawpilePatch(null, { rating: null, bookRatingChanged: true, cawpile: null }) }

    expect(after).toEqual({ rating: 4, ratingExact: null, cawpile: null })
  })
})

describe('CAWPILE routes', () => {
  it('saves a book rating with PUT and removes it with DELETE', async () => {
    vi.mocked(api).mockImplementation(async () => Response.json({ id: 12, rating: 4, cawpile: scored }))
    const request = { variant: scored.variant, scores: scored.scores }

    await expect(saveBookCawpile(12, request)).resolves.toMatchObject({ id: 12, cawpile: scored })
    expect(api).toHaveBeenLastCalledWith('/api/v1/books/12/cawpile', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
    })

    await saveBookCawpile(12, null)
    expect(api).toHaveBeenLastCalledWith('/api/v1/books/12/cawpile', { method: 'DELETE' })
  })

  it('saves and removes a read rating on the History route', async () => {
    vi.mocked(api).mockImplementation(async () => Response.json({ rating: 4, bookRatingChanged: true, cawpile: scored }))

    await expect(saveReadCawpile(31, { variant: 'nonfiction', scores: scored.scores })).resolves.toMatchObject({ bookRatingChanged: true })
    expect(vi.mocked(api).mock.calls[0]?.[0]).toBe('/api/v1/reading-history/31/cawpile')
    expect(vi.mocked(api).mock.calls[0]?.[1]?.method).toBe('PUT')

    await saveReadCawpile(31, null)
    expect(api).toHaveBeenLastCalledWith('/api/v1/reading-history/31/cawpile', { method: 'DELETE' })
  })

  it('rejects when the server refuses the write', async () => {
    vi.mocked(api).mockResolvedValue(new Response(null, { status: 409 }))

    await expect(saveBookCawpile(12, null)).rejects.toThrow('HTTP 409')
  })
})
