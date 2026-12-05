import { describe, expect, it } from 'vitest'
import type { ReleaseCandidateItem } from '@bookorbit/types'
import { releaseBibliography } from '../releaseBibliography'

function bibliography(fields: Partial<ReleaseCandidateItem>) {
  return releaseBibliography(fields as ReleaseCandidateItem)
}

describe('releaseBibliography', () => {
  it('omits absent, null and blank fields from legacy or partial responses', () => {
    expect(bibliography({})).toEqual([])
    expect(bibliography({ bookTitle: null, author: ' ', sourceIdentifier: '' })).toEqual([])
    expect(bibliography({ author: ' Jane Austen ' })).toEqual([{ field: 'author', value: 'Jane Austen' }])
  })

  it.each(['978-0-14-143951-8', '0141439513', 'ISBN-13: 9780141439518', 'ISBN 0141439513'])(
    'labels the validated ISBN %s without rewriting it',
    (identifier) => {
      expect(bibliography({ sourceIdentifier: identifier })).toEqual([{ field: 'isbn', value: identifier }])
    },
  )

  it.each(['ASIN:B00FIXTURE1', 'ASIN:0141439513', '9780141439519', '0141439514', 'catalogue:9780141439518', '9780141439518, 0141439513'])(
    'keeps %s as a source identifier',
    (identifier) => {
      expect(bibliography({ sourceIdentifier: identifier })).toEqual([{ field: 'sourceIdentifier', value: identifier }])
    },
  )
})
