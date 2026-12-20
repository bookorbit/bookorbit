import { describe, expect, it } from 'vitest'
import type { DiscoverSuggestion } from '@bookorbit/types'
import { mergePages } from '../merge'

function suggestion(overrides: Partial<DiscoverSuggestion>): DiscoverSuggestion {
  return {
    title: 'The Valley',
    authors: ['Robin Lake'],
    coverUrl: null,
    coverShape: 'square',
    links: [],
    narrators: [],
    reasons: [],
    score: 0,
    sourceScores: {},
    workKey: 'the valley|robin lake',
    ...overrides,
  }
}

const goodreads = suggestion({
  title: 'The Valley (Goodreads)',
  coverUrl: '/api/v1/discover/covers/goodreads/1i-2',
  coverShape: 'portrait',
  links: [{ source: 'goodreads', id: '9', url: 'https://www.goodreads.com/book/show/9' }],
  rating: 3.9,
  ratingCount: 410,
  reasons: [{ bookId: 4, title: 'First', kind: 'favorite' }],
  sourceScores: { goodreads: 0.9 },
  score: 0.9,
})
const audible = suggestion({
  title: 'The Valley',
  coverUrl: '/api/v1/discover/covers/audible/abc',
  links: [{ source: 'audible', id: 'B000000001', url: 'https://www.audible.com/pd/B000000001' }],
  narrators: ['Jo'],
  durationSeconds: 3600,
  reasons: [{ bookId: 4, title: 'First', kind: 'favorite' }],
  sourceScores: { audible: 0.8 },
  score: 0.8,
})

describe('merging discovery pages', () => {
  it('takes the preferred site details and lists each seed once when the other site answers later', () => {
    const [merged] = mergePages([goodreads], [audible])
    expect(merged).toMatchObject({
      title: 'The Valley',
      coverShape: 'square',
      narrators: ['Jo'],
      durationSeconds: 3600,
      rating: 3.9,
      ratingCount: 410,
      ratingSource: 'goodreads',
      reasons: [{ bookId: 4 }],
      sourceScores: { audible: 0.8, goodreads: 0.9 },
    })
    expect(merged!.links.map((link) => link.source)).toEqual(['audible', 'goodreads'])
    expect(merged!.score).toBeCloseTo(1.7)
  })

  it('keeps both site scores and their counts when the same work arrives on separate pages', () => {
    const ratedAudio = { ...audible, rating: 4.7, ratingSource: 'audible' as const, ratingCount: 80 }
    const expected = {
      rating: 4.7,
      ratingSource: 'audible',
      ratingCount: 80,
      ratings: [
        { source: 'audible', rating: 4.7, count: 80 },
        { source: 'goodreads', rating: 3.9, count: 410 },
      ],
    }
    expect(mergePages([ratedAudio], [goodreads])[0]).toMatchObject(expected)
    const merged = mergePages([goodreads], [ratedAudio])
    expect(merged[0]).toMatchObject(expected)
    expect(mergePages(merged, [audible])[0]).toMatchObject(expected)
  })

  it('counts a Goodreads repeat once and adds up Audible agreement across pages', () => {
    const second = { ...goodreads, reasons: [{ bookId: 8, title: 'Second', kind: 'library' as const }], sourceScores: { goodreads: 0.5 }, score: 0.5 }
    const again = { ...audible, reasons: [{ bookId: 8, title: 'Second', kind: 'library' as const }], sourceScores: { audible: 0.6 }, score: 0.6 }
    const [merged] = mergePages([goodreads], [second])
    expect(merged!.sourceScores.goodreads).toBe(0.9)
    expect(merged!.reasons.map((reason) => reason.bookId)).toEqual([4, 8])
    const [summed] = mergePages([audible], [again])
    expect(summed!.sourceScores.audible).toBeCloseTo(1.4)
    expect(summed!.score).toBeCloseTo(1.4)
  })

  it('ranks a work that gains a site above one that did not', () => {
    const other = suggestion({ workKey: 'other', score: 1.2, sourceScores: { audible: 1.2 } })
    expect(mergePages([other, goodreads], [audible]).map((item) => item.workKey)).toEqual(['the valley|robin lake', 'other'])
  })
})
