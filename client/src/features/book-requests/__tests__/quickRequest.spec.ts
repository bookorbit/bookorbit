import { describe, expect, it } from 'vitest'
import { MetadataProviderKey } from '@bookorbit/types'
import type { CandidateGroup } from '../composables/useCandidateGroups'
import { matchRequestWork } from '../quickRequest'

function group(title: string, authors: string[], providers: MetadataProviderKey[] = [MetadataProviderKey.GOOGLE]): CandidateGroup {
  return { key: `${title}|${authors.join()}`, title, authors, providers } as unknown as CandidateGroup
}

describe('matchRequestWork', () => {
  it('takes the result with the same title and an author in common', () => {
    const right = group('The Pirate Queen', ['Ariel Lawhon'])
    const result = matchRequestWork([group('The Pirate Queen', ['Susan Ronald']), right], { title: 'The Pirate Queen', authors: ['Ariel Lawhon'] })
    expect(result.match).toBe(right)
    expect(result.choices).toHaveLength(2)
    expect(result.sharedTitle).toBe(true)
  })

  it('reads names written another way round, with initials, titles or accents', () => {
    const matched = (asked: string, found: string) =>
      matchRequestWork([group('A Book', [found])], { title: 'A Book', authors: [asked] }).match !== null
    expect(matched('Arthur Conan Doyle', 'Doyle, Sir Arthur Conan')).toBe(true)
    expect(matched('J. R. R. Tolkien', 'JRR Tolkien')).toBe(true)
    expect(matched('Gabriel García Márquez', 'Gabriel Garcia Marquez')).toBe(true)
  })

  it('never guesses when only the title agrees', () => {
    const result = matchRequestWork([group('The Pirate Queen', ['Susan Ronald'])], { title: 'The Pirate Queen', authors: ['Ariel Lawhon'] })
    expect(result.match).toBeNull()
    expect(result.choices).toHaveLength(1)
  })

  it('does not take a different book by the same author that only starts with the title', () => {
    const groups = [group('Dune: The Graphic Novel', ['Frank Herbert']), group('Dune: The Illustrated Edition', ['Frank Herbert'])]
    expect(matchRequestWork(groups, { title: 'Dune', authors: ['Frank Herbert'] }).match).toBeNull()
    const dune = group('Dune', ['Frank Herbert'])
    expect(matchRequestWork([...groups, dune], { title: 'Dune', authors: ['Frank Herbert'] }).match).toBe(dune)
  })

  it('accepts a title that differs only by its subtitle when it is the single one', () => {
    const only = group('The Frozen River: A Novel', ['Ariel Lawhon'])
    expect(matchRequestWork([only], { title: 'The Frozen River', authors: ['Ariel Lawhon'] }).match).toBe(only)
  })

  it('prefers the result most sites confirm', () => {
    const confirmed = group('Emma', ['Jane Austen', 'Juliet Stevenson'], [MetadataProviderKey.GOOGLE, MetadataProviderKey.AMAZON])
    expect(matchRequestWork([group('Emma', ['Jane Austen']), confirmed], { title: 'Emma', authors: ['Jane Austen'] }).match).toBe(confirmed)
  })

  it('offers the closest results, a handful at most, when nothing shares the title', () => {
    const groups = Array.from({ length: 9 }, (_, index) => group(`Other ${index}`, ['Somebody']))
    const result = matchRequestWork(groups, { title: 'Missing', authors: ['Nobody'] })
    expect(result).toMatchObject({ match: null, sharedTitle: false })
    expect(result.choices).toHaveLength(6)
  })
})
