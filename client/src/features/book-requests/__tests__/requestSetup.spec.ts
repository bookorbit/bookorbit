import { describe, expect, it } from 'vitest'
import { sameSetup, setupFrom } from '../requestSetup'

const NO_FORMATS = { ebook: [], audiobook: [] }

describe('setupFrom', () => {
  it('keeps only what differs from doing nothing', () => {
    expect(setupFrom({ libraryId: 1, choice: 'ebook', preferredFormats: NO_FORMATS, audiobookLibraryId: 1 })).toEqual({
      libraryId: 1,
      media: 'ebook',
    })
    expect(setupFrom({ libraryId: 1, choice: 'pair', preferredFormats: NO_FORMATS, audiobookLibraryId: 1 })).toEqual({ libraryId: 1, media: 'both' })
  })

  it('keeps the formats of the media it asks for and an audiobook sent elsewhere', () => {
    const preferredFormats = { ebook: ['epub'], audiobook: ['m4b'] }
    expect(setupFrom({ libraryId: 1, choice: 'ebook', preferredFormats, audiobookLibraryId: 2 })).toEqual({
      libraryId: 1,
      media: 'ebook',
      preferredFormats: { ebook: ['epub'] },
    })
    expect(setupFrom({ libraryId: 1, choice: 'pair', preferredFormats, audiobookLibraryId: 2 })).toEqual({
      libraryId: 1,
      media: 'both',
      preferredFormats: { ebook: ['epub'], audiobook: ['m4b'] },
      audiobookLibraryId: 2,
    })
  })
})

describe('sameSetup', () => {
  it('ignores the order formats were picked in and an audiobook library that changes nothing', () => {
    expect(
      sameSetup(
        { libraryId: 1, media: 'ebook', preferredFormats: { ebook: ['pdf', 'epub'] } },
        { libraryId: 1, media: 'ebook', preferredFormats: { ebook: ['epub', 'pdf'] } },
      ),
    ).toBe(true)
    expect(sameSetup({ libraryId: 1, media: 'both', audiobookLibraryId: 1 }, { libraryId: 1, media: 'both' })).toBe(true)
    expect(sameSetup({ libraryId: 1, media: 'ebook', audiobookLibraryId: 2 }, { libraryId: 1, media: 'ebook' })).toBe(true)
  })

  it('tells apart the medium, the formats and where the audiobook goes', () => {
    expect(sameSetup({ libraryId: 1, media: 'ebook' }, { libraryId: 1, media: 'audiobook' })).toBe(false)
    expect(sameSetup({ libraryId: 1, media: 'ebook' }, { libraryId: 1, media: 'ebook', preferredFormats: { ebook: ['epub'] } })).toBe(false)
    expect(sameSetup({ libraryId: 1, media: 'both' }, { libraryId: 1, media: 'both', audiobookLibraryId: 2 })).toBe(false)
  })
})
