import { describe, expect, it } from 'vitest'

import { storyGuideCountItems } from './story-guide-counts'

describe('storyGuideCountItems', () => {
  it('gives each kind a number, a word and a whole phrase, in the order the card shows them', () => {
    expect(storyGuideCountItems({ people: 29, places: 24, terms: 16, ties: 31, summaries: 14 })).toEqual([
      { kind: 'people', count: 29, value: '29', label: 'People', phrase: '29 people' },
      { kind: 'places', count: 24, value: '24', label: 'Places', phrase: '24 places' },
      { kind: 'terms', count: 16, value: '16', label: 'Terms', phrase: '16 terms' },
      { kind: 'ties', count: 31, value: '31', label: 'Ties', phrase: '31 ties' },
      { kind: 'summaries', count: 14, value: '14', label: 'Summaries', phrase: '14 chapter summaries' },
    ])
  })

  it('leaves out a kind the guide holds none of, so a short story has no "0 ties"', () => {
    const items = storyGuideCountItems({ people: 16, places: 3, terms: 14, ties: 0, summaries: 0 })
    expect(items.map((item) => item.kind)).toEqual(['people', 'places', 'terms'])
  })

  it('uses the singular for one', () => {
    const [person, place] = storyGuideCountItems({ people: 1, places: 1, terms: 0, ties: 0, summaries: 0 })
    expect(person).toMatchObject({ label: 'Person', phrase: '1 person' })
    expect(place).toMatchObject({ label: 'Place', phrase: '1 place' })
  })

  it('shortens a count past a thousand, so a row of counts keeps its width', () => {
    const [people, places] = storyGuideCountItems({ people: 999, places: 1234, terms: 0, ties: 0, summaries: 0 })
    expect(people?.value).toBe('999')
    expect(places?.value).toBe('1.2K')
  })

  it('has nothing for a guide whose counts are not known, or are not numbers', () => {
    expect(storyGuideCountItems(null)).toEqual([])
    expect(storyGuideCountItems(undefined)).toEqual([])
    expect(storyGuideCountItems({ people: Number.NaN, places: -2, terms: 0, ties: 0, summaries: 0 })).toEqual([])
  })
})
