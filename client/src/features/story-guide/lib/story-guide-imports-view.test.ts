import { describe, expect, it } from 'vitest'
import type { StoryGuideFacts, StoryGuideImport } from '@bookorbit/types'

import { storyGuideChangedText, storyGuideImportRow } from './story-guide-imports-view'

const YEAR = new Date().getFullYear()
const FACTS: StoryGuideFacts = {
  builtAt: `${YEAR}-06-15T12:00:00.000Z`,
  models: ['m'],
  people: 1204,
  places: 24,
  terms: 16,
  ties: 31,
  summaries: 14,
  fixes: 0,
}
const BOOK = { bookId: 7, fileId: 70, title: 'Emma', byline: 'Jane Austen and others', image: '/cover' }

const item = (overrides: Partial<StoryGuideImport> = {}): StoryGuideImport => ({
  id: 4,
  fileName: 'emma-final.storyguide',
  status: 'attached',
  createdAt: `${YEAR}-06-20T12:00:00.000Z`,
  source: { title: 'Emma, or so', authors: ['Jane Austen'] },
  book: BOOK,
  guide: FACTS,
  ...overrides,
})
const choose = (overrides: Partial<StoryGuideImport>) => item({ status: 'choose', ...overrides })

describe('storyGuideImportRow', () => {
  it('goes by the book here, then by the one the file names, then by the file', () => {
    expect(storyGuideImportRow(item())).toMatchObject({
      title: 'Emma',
      byline: 'Jane Austen and others',
      image: '/cover',
      bookId: 7,
      date: 'Built Jun 15',
    })
    expect(storyGuideImportRow(item({ book: null }))).toMatchObject({ title: 'Emma, or so', byline: 'Jane Austen', image: null, bookId: null })
    expect(storyGuideImportRow(item({ book: { ...BOOK, title: null, byline: null } }))).toMatchObject({ title: 'Emma, or so', byline: 'Jane Austen' })
    expect(storyGuideImportRow(item({ book: null, source: null, guide: null }))).toMatchObject({
      title: 'emma-final.storyguide',
      byline: null,
      date: null,
    })
  })

  it('names the year of a guide from another one', () => {
    expect(storyGuideImportRow(item({ guide: { ...FACTS, builtAt: '2024-06-15T12:00:00.000Z' } })).date).toBe('Built Jun 15, 2024')
  })

  it('compares with the guide the book has', () => {
    const compare = { current: { ...FACTS, people: 29, ties: 40 }, currentLocated: 1, tag: 't', people: [] }
    expect(storyGuideImportRow(choose({ compare }))).toMatchObject({
      tone: 'ask',
      text: 'Has a guide. People 29 → 1,204, ties 40 → 31',
      action: 'compare',
    })
  })

  it('names the chapters a copy does not have', () => {
    const missing = (...titles: string[]) => storyGuideImportRow(choose({ fit: { located: 0.8, gap: true, missing: titles } }))
    expect(missing()).toMatchObject({ text: 'Fits most of this copy', action: 'review' })
    expect(missing('Volume II').text).toContain('Volume II')
    expect(missing('Volume II', 'Volume III', 'The End').text).toMatch(/Volume II.*2 more/)
  })

  it('says why a guide waits', () => {
    const waits = (overrides: Partial<StoryGuideImport>) => storyGuideImportRow(item({ status: 'waiting', ...overrides }))
    expect(waits({ book: null })).toMatchObject({
      title: 'Emma, or so',
      tone: 'waiting',
      text: 'Not in your library yet',
      date: 'Since Jun 20',
      action: 'pick',
    })
    expect(waits({ reason: 'building' })).toMatchObject({ title: 'Emma', text: 'Added once the build for this book has ended' })
    // The book that was tried is not the one it is for.
    expect(waits({ reason: 'no-match', book: { ...BOOK, title: 'Persuasion' } })).toMatchObject({
      title: 'Emma, or so',
      bookId: null,
      text: "Persuasion isn't the book it was made for",
    })
    expect(waits({ reason: 'box-set', book: { ...BOOK, title: 'Austen' } }).text).toBe('Austen holds more than one book')
    expect(waits({ reason: 'no-match', book: null }).text).toBe('Not in your library yet')
  })

  it('says why a file cannot be used, with the rest of it as a hint', () => {
    const refused = (overrides: Partial<StoryGuideImport>) => storyGuideImportRow(item({ status: 'refused', ...overrides }))
    expect(refused({ reason: 'damaged', book: null, source: null, guide: null })).toMatchObject({
      tone: 'refused',
      text: 'This file is damaged',
      action: null,
    })
    expect(refused({ reason: 'damaged' }).hint).toBeTruthy()
    expect(refused({ reason: 'failed' }).action).toBe('again')
    expect(refused({ reason: 'failed', book: null }).action).toBeNull()
  })

  it('says what came of one that is done, and offers to put back the guide it replaced', () => {
    const previous = { tag: 't', until: '', builtAt: '', models: [], replacedAt: '' } as unknown as StoryGuideImport['previous']
    expect(storyGuideImportRow(item())).toMatchObject({ tone: 'added', text: 'Added', action: null })
    expect(storyGuideImportRow(item({ fixesAdded: 2 })).text).toBe('Added, with 2 fixes')
    expect(storyGuideImportRow(item({ previous, fixesAdded: 2 }))).toMatchObject({
      text: 'Added in the place of the guide it had',
      action: 'putBack',
    })
    expect(storyGuideImportRow(item({ superseded: true }))).toMatchObject({ text: 'Added. The book no longer uses it.', action: null })
    expect(storyGuideImportRow(item({ status: 'unchanged' }))).toMatchObject({ tone: 'same', text: 'The book already had this guide' })
    expect(storyGuideImportRow(item({ status: 'unchanged', fixesAdded: 1 })).text).toBe('The book already had this guide. 1 fix was added.')
    expect(storyGuideImportRow(item({ status: 'kept' }))).toMatchObject({ tone: 'same', text: 'Not used' })
  })
})

describe('storyGuideChangedText', () => {
  it('counts, and says when others were faster', () => {
    expect(storyGuideChangedText('used', { changed: 2 })).toBe('Using 2 imported guides.')
    expect(storyGuideChangedText('kept', { changed: 1 })).toBe('1 book stays as it is.')
    expect(storyGuideChangedText('removed', { changed: 0 })).toBe('Nothing was left to remove.')
  })
})
