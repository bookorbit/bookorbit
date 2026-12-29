import { describe, expect, it } from 'vitest'
import { MetadataProviderKey, type BookRequestSubmitResult, type MetadataCandidate } from '@bookorbit/types'
import { joinedNarratorText, narratorsNamedIn } from '../requestNarrator'

const candidate = (...narrators: string[]): MetadataCandidate => ({
  provider: MetadataProviderKey.AUDIBLE,
  providerId: narrators.join('+'),
  narrators,
})

describe('narratorsNamedIn', () => {
  it('lists each lead reader once, in result order, however the name is punctuated', () => {
    expect(narratorsNamedIn([candidate('R.C. Bray'), candidate(), candidate('Wil Wheaton', 'Somebody Else'), candidate('R C Bray')])).toEqual([
      'R.C. Bray',
      'Wil Wheaton',
    ])
  })

  it('stops at six, so a long result list stays a short row of choices', () => {
    expect(narratorsNamedIn(Array.from({ length: 9 }, (_, index) => candidate(`Reader ${index}`)))).toHaveLength(6)
  })
})

describe('joinedNarratorText', () => {
  const t = (key: string, named: Record<string, unknown>) => `${key} ${JSON.stringify(named)}`
  const result = (narrator: string | null, subscribed = true) => ({ request: { narrator }, subscribed }) as BookRequestSubmitResult

  it('says which recording the joined request is for when it is not the one asked for', () => {
    expect(joinedNarratorText(result('Wil Wheaton'), 'R.C. Bray', t)).toBe('bookRequests.search.joinedOtherNarrator {"narrator":"Wil Wheaton"}')
    expect(joinedNarratorText(result(null), 'R.C. Bray', t)).toBe('bookRequests.search.joinedAnyNarrator {}')
  })

  it.each([
    ['the joined request asks for the same reader', result('R C Bray'), 'R.C. Bray'],
    ['nobody was asked for', result('Wil Wheaton'), null],
    ['the request is a new one', result('R.C. Bray', false), 'R.C. Bray'],
  ])('says nothing when %s', (_case, submitted, asked) => {
    expect(joinedNarratorText(submitted, asked, t)).toBeNull()
  })
})
