import { describe, expect, it } from 'vitest'
import { READ_ALOUD_MAX_AUDIO_FILES, type BookFileRef } from '@bookorbit/types'

import { hasReadAloudSources, hasStoryGuideText } from '../book-create-actions'

let nextId = 1

function file(format: string | null, overrides: Partial<BookFileRef> = {}): BookFileRef {
  return { id: nextId++, format, role: 'content', sizeBytes: 1_000, ...overrides }
}

function tracks(count: number): BookFileRef[] {
  return Array.from({ length: count }, () => file('mp3'))
}

describe('hasStoryGuideText', () => {
  it.each(['epub', 'KEPUB', 'mobi', 'azw3', 'azw'])('accepts a %s file', (format) => {
    expect(hasStoryGuideText([file(format)])).toBe(true)
  })

  it.each(['pdf', 'cbz', 'm4b', 'fb2'])('refuses a book whose only file is %s', (format) => {
    expect(hasStoryGuideText([file(format)])).toBe(false)
  })

  it('finds the readable file among others', () => {
    expect(hasStoryGuideText([file('pdf'), file('m4b'), file('epub')])).toBe(true)
  })

  it('ignores a text file that is not one of the book contents', () => {
    expect(hasStoryGuideText([file('epub', { role: 'supplementary' })])).toBe(false)
  })

  it('refuses a book with no files', () => {
    expect(hasStoryGuideText([])).toBe(false)
  })
})

describe('hasReadAloudSources', () => {
  it('needs an EPUB and an audiobook in the same book', () => {
    expect(hasReadAloudSources([file('epub'), file('m4b')])).toBe(true)
    expect(hasReadAloudSources([file('epub')])).toBe(false)
    expect(hasReadAloudSources([file('m4b')])).toBe(false)
  })

  it('accepts a multi-track audiobook', () => {
    expect(hasReadAloudSources([file('epub'), ...tracks(12)])).toBe(true)
  })

  it('does not count an EPUB that already narrates itself', () => {
    const readAlong = file('epub', { mediaOverlay: { available: true, durationSeconds: 3_600 } })
    expect(hasReadAloudSources([readAlong, file('m4b')])).toBe(false)
    expect(hasReadAloudSources([readAlong, file('epub'), file('m4b')])).toBe(true)
  })

  it('wants an EPUB, not another ebook format', () => {
    expect(hasReadAloudSources([file('kepub'), file('m4b')])).toBe(false)
    expect(hasReadAloudSources([file('pdf'), file('m4b')])).toBe(false)
  })

  it('refuses an audiobook with more tracks than the worker takes', () => {
    expect(hasReadAloudSources([file('epub'), ...tracks(READ_ALOUD_MAX_AUDIO_FILES)])).toBe(true)
    expect(hasReadAloudSources([file('epub'), ...tracks(READ_ALOUD_MAX_AUDIO_FILES + 1)])).toBe(false)
  })

  it('ignores files that are not book contents', () => {
    expect(hasReadAloudSources([file('epub'), file('mp3', { role: 'supplementary' })])).toBe(false)
  })
})
