import { describe, expect, it } from 'vitest'
import { STORY_GUIDE_IMPORT_REASONS, type StoryGuideCompare, type StoryGuideFacts } from '@bookorbit/types'

import {
  storyGuideCompareRows,
  storyGuideFactsText,
  storyGuideImportAnswer,
  storyGuideImportedText,
  type StoryGuideImportOutcome,
} from './story-guide-import-view'

const FACTS: StoryGuideFacts = {
  builtAt: '2026-11-28T12:00:00.000Z',
  models: ['gpt-6.1-terra', 'gpt-6-luna'],
  people: 29,
  places: 24,
  terms: 16,
  ties: 31,
  summaries: 14,
  fixes: 3,
}

function refused(outcome: Partial<StoryGuideImportOutcome>): StoryGuideImportOutcome {
  return { status: 'refused', ...outcome }
}

describe('storyGuideImportAnswer', () => {
  const source = { title: 'Emma', authors: ['Jane Austen'] }

  it('names the book a guide was made for, and offers to import it there, or to keep it until that book is here', () => {
    expect(storyGuideImportAnswer(refused({ reason: 'no-match', source }))).toEqual({
      icon: 'book',
      tone: 'warning',
      title: 'This guide is for another book',
      body: 'It was made for Emma by Jane Austen.',
      action: 'keep',
    })
    expect(storyGuideImportAnswer(refused({ reason: 'no-match', source, suggestion: { bookId: 4, fileId: 9, title: 'Emma' } }))).toMatchObject({
      tone: 'info',
      body: 'It was made for Emma by Jane Austen. That book is in your library.',
      action: 'there',
    })
    expect(storyGuideImportAnswer(refused({ reason: 'no-match', source: { title: 'Emma', authors: [' '] } })).body).toBe('It was made for Emma.')
    expect(storyGuideImportAnswer(refused({ reason: 'no-match', source: { title: null, authors: [] } })).body).toBe(
      "It doesn't fit the text of this one.",
    )
  })

  it('tells another edition of the book from another book', () => {
    const fit = { located: 0.614, gap: false, missing: [] }
    expect(storyGuideImportAnswer(refused({ reason: 'no-match', source, fit }))).toMatchObject({
      title: "This guide doesn't fit this copy",
      body: 'It was made for an edition with a different text. Only 61% of that text is in this copy.',
      action: 'keep',
    })
    expect(storyGuideImportAnswer(refused({ reason: 'no-match', source, fit: { ...fit, located: 0.16 } })).title).toBe(
      'This guide is for another book',
    )
  })

  it('names the language of a guide and the ones that are supported', () => {
    expect(storyGuideImportAnswer(refused({ reason: 'language', detail: 'fr', languages: ['en', 'es'] }))).toMatchObject({
      title: 'This guide is in French',
      body: 'Story guides support books in English and Spanish.',
    })
    expect(storyGuideImportAnswer(refused({ reason: 'language' }))).toMatchObject({
      title: "This guide is in a language that isn't supported",
      body: "Story guides don't support that language yet.",
    })
  })

  it('counts what a reason counts', () => {
    expect(storyGuideImportAnswer(refused({ reason: 'spoilers', detail: '14' })).body).toBe(
      '14 of its lines name people before the book does. Nothing was imported.',
    )
    expect(storyGuideImportAnswer(refused({ reason: 'spoilers' })).body).toBe(
      'Some of its lines name people before the book does. Nothing was imported.',
    )
    expect(storyGuideImportAnswer(refused({ reason: 'newer-version', detail: '3.20.0' })).body).toBe(
      'It was made by version 3.20.0. Update this server to use it.',
    )
    expect(storyGuideImportAnswer(refused({ reason: 'newer-version' })).body).toBe('Update this server to use it.')
    expect(storyGuideImportAnswer(refused({ reason: 'too-large' })).body).toBe('A story guide can be 2 MB at most.')
  })

  it('says that a guide is here already, with the fixes that were new', () => {
    expect(storyGuideImportAnswer({ status: 'unchanged', fixesAdded: 0 })).toMatchObject({
      tone: 'info',
      title: 'This guide is already here',
      body: "It's the same as the one in use. Nothing changed.",
    })
    expect(storyGuideImportAnswer({ status: 'unchanged', fixesAdded: 2 }).body).toBe(
      "It's the same as the one in use. 2 fixes for everyone came with it.",
    )
  })

  it('has words of its own for every reason, and can try again where the file was kept', () => {
    const answers = STORY_GUIDE_IMPORT_REASONS.map((reason) => storyGuideImportAnswer(refused({ reason })))
    expect(new Set(answers.map((answer) => answer.title)).size).toBe(answers.length)
    for (const { title, body } of answers) {
      expect(`${title} ${body}`).not.toMatch(/book\.detail|[{}]|undefined| \.|\s\s/)
    }
    const again = STORY_GUIDE_IMPORT_REASONS.filter((reason) => storyGuideImportAnswer(refused({ reason })).action === 'again')
    expect(again).toEqual(['building', 'unreadable', 'failed'])
    expect(storyGuideImportAnswer(refused({ reason: 'from-the-future' as never }))).toMatchObject({
      title: "The guide couldn't be imported",
      action: null,
    })
  })
})

describe('what a guide holds', () => {
  it('is said without what there is none of', () => {
    expect(storyGuideFactsText(FACTS, ['people', 'places', 'terms', 'ties', 'summaries'])).toBe(
      '29 people, 24 places, 16 terms, 31 ties, and 14 chapter summaries',
    )
    expect(storyGuideFactsText({ ...FACTS, people: 1, ties: 0 }, ['people', 'places', 'ties'])).toBe('1 person and 24 places')
    expect(storyGuideImportedText(FACTS)).toBe('29 people, 24 places, and 31 ties. Ready in the BookOrbit apps.')
    expect(storyGuideImportedText(null)).toBe('Ready in the BookOrbit apps')
  })
})

describe('storyGuideCompareRows', () => {
  const compare: StoryGuideCompare = {
    current: {
      builtAt: '2026-08-14T12:00:00.000Z',
      models: ['gemini-2.5-flash'],
      people: 21,
      places: 24,
      terms: 20,
      ties: 14,
      summaries: 14,
      fixes: 6,
    },
    currentLocated: 1,
    tag: 'a'.repeat(64),
    people: [],
  }
  const rowOf = (id: string, ...rest: [StoryGuideFacts?, Parameters<typeof storyGuideCompareRows>[2]?]) =>
    storyGuideCompareRows(compare, rest[0] ?? FACTS, rest[1]).find((row) => row.id === id)!

  it('marks the side that has more, and neither when they are even', () => {
    expect(rowOf('people')).toMatchObject({ label: 'People', current: { text: '21', ahead: null }, imported: { text: '29', ahead: '+8' } })
    expect(rowOf('terms')).toMatchObject({ current: { text: '20', ahead: '+4' }, imported: { text: '16', ahead: null } })
    expect(rowOf('places')).toMatchObject({ current: { ahead: null }, imported: { ahead: null } })
    expect(rowOf('built')).toMatchObject({ current: { text: 'Aug 14, 2026' }, imported: { text: 'Nov 28, 2026' } })
    expect(rowOf('models').imported.models).toEqual(['gpt-6.1-terra', 'gpt-6-luna'])
  })

  it('says what becomes of the fixes on either side', () => {
    expect(rowOf('fixes')).toMatchObject({
      current: { text: '6', note: 'kept either way' },
      imported: { text: '3', note: 'come with it' },
    })
    expect(rowOf('fixes', { ...FACTS, fixes: 0 }).imported).toMatchObject({ text: '0', note: null })
  })

  it('says how much of the book each has here', () => {
    const whole = { located: 1, gap: false, missing: [] }
    expect(rowOf('fit', FACTS, whole)).toMatchObject({ current: { text: 'The whole book' }, imported: { text: 'The whole book' } })
    expect(rowOf('fit', FACTS, { ...whole, located: 0.972 }).imported.text).toBe('97%, some details may show late')
    expect(rowOf('fit', FACTS, { ...whole, located: 0.994 }).imported.text).toBe('99%, some details may show late')
    const chapters = [true, true, false].map((here) => ({ share: 1 / 3, here }))
    expect(rowOf('fit', FACTS, { located: 0.9, gap: true, missing: ['The End'], chapters }).imported.text).toBe('2 of 3 chapters')
  })
})
