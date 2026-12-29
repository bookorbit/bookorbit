import { describe, expect, it } from 'vitest'

import { shortName, withShortNames } from './short-names'

describe('shortName', () => {
  it('leaves a name that fits', () => {
    expect(shortName('The Moonstone')).toBe('The Moonstone')
    expect(shortName('x'.repeat(32))).toBe('x'.repeat(32))
  })

  it('cuts between two words, without what stood before the cut', () => {
    expect(shortName('Frankenstein; or, The Modern Prometheus')).toBe('Frankenstein; or, The Modern…')
    expect(shortName('One Hundred Years of Solitude: A Novel')).toBe('One Hundred Years of Solitude…')
  })

  it('cuts a single long word, and never inside a character', () => {
    expect(shortName('\u{1f600}'.repeat(40))).toBe(`${'\u{1f600}'.repeat(31)}…`)
  })
})

describe('withShortNames', () => {
  const long = 'A very long name that goes on and on and on'

  it('shortens what people named, and changes nothing else', () => {
    const facts = { book: { title: long, author: long }, books: [{ title: long }], library: { id: 1, name: long }, requestedBy: long, count: 3 }
    const short = shortName(long)

    expect(withShortNames(facts)).toEqual({
      book: { title: short, author: long },
      books: [{ title: short }],
      library: { id: 1, name: short },
      requestedBy: short,
      count: 3,
    })
    expect(facts.book.title).toBe(long)
  })

  it('manages with facts that say nothing', () => {
    expect(withShortNames({ book: { title: null }, library: null, requestedBy: null })).toEqual({
      book: { title: null },
      library: null,
      requestedBy: null,
    })
  })
})
