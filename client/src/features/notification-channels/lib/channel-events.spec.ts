import { describe, expect, it } from 'vitest'
import {
  CHANNEL_LEVEL_CATEGORIES,
  CHANNEL_REQUEST_EVENTS,
  Permission,
  channelLevel,
  channelLevelCategories,
  channelPresetEvents,
} from '@bookorbit/types'

import {
  SHARED_EVENT_SCOPE as SHARED,
  channelSends as sendsOf,
  chosenPreset,
  listedRequestEvents,
  newBooksLevel,
  personalEventScope,
  presetChoices,
  presetEvents,
  requestLevel,
  scopeOfChannel,
  withLevel,
  withNewBooks,
  withRequestEvent,
  withRequestLevel,
} from './channel-events'

const preset = (id: Parameters<typeof channelPresetEvents>[0]) => channelPresetEvents(id, 'shared')
const channelSends = (events: ReturnType<typeof preset>) => sendsOf(events, SHARED)

describe('the events a shared channel can send', () => {
  it('lists each kind of event once', () => {
    const offers = SHARED.groups.flatMap((group) => group.offers)

    expect(new Set(offers).size).toBe(offers.length)
    expect([...offers].sort()).toEqual(
      ['bookRequests', 'newBooks', ...CHANNEL_LEVEL_CATEGORIES.filter((category) => category !== 'achievements')].sort(),
    )
  })

  it('leaves requests that needed no approval to be chosen, except in "Everything"', () => {
    expect(listedRequestEvents(preset('requests_and_problems'), SHARED)).toEqual(
      CHANNEL_REQUEST_EVENTS.filter((event) => event !== 'book_request_auto_approved'),
    )
    expect(listedRequestEvents(preset('everything'), SHARED)).toEqual(CHANNEL_REQUEST_EVENTS)
  })
})

describe('for somebody who does not see every library', () => {
  const limited = { ...SHARED, libraryIds: [3, 5] }
  const offersNewBooks = (scope: typeof SHARED) => scope.groups.some(({ offers }) => offers.includes('newBooks'))

  it('starts a preset with the libraries they see, which is a choice by hand and still shows as that preset', () => {
    const events = presetEvents('requests_and_problems', limited)

    expect(events).toEqual({ ...preset('requests_and_problems'), preset: 'custom', newBooks: [3, 5] })
    expect(chosenPreset(events, limited)).toBe('requests_and_problems')
    expect(chosenPreset({ ...events, newBooks: [5, 3] }, limited)).toBe('requests_and_problems')
    expect(chosenPreset({ ...events, newBooks: [3] }, limited)).toBe('custom')
    expect(presetEvents('problems', limited)).toEqual(preset('problems'))
  })

  it('has no new books for whoever sees no library, unless the channel has some', () => {
    const none = { ...SHARED, libraryIds: [] }

    expect(presetEvents('everything', none).newBooks).toBe('off')
    expect(offersNewBooks(scopeOfChannel(none, null))).toBe(false)
    expect(offersNewBooks(scopeOfChannel(none, { ...preset('problems'), preset: 'custom' }))).toBe(false)
    expect(offersNewBooks(scopeOfChannel(none, { ...preset('everything'), preset: 'custom', newBooks: [9] }))).toBe(true)
  })

  it('leaves all libraries to a channel that was saved with them, and to nobody else', () => {
    expect(scopeOfChannel(limited, preset('everything')).libraryIds).toBeNull()
    expect(scopeOfChannel(limited, preset('problems')).libraryIds).toEqual([3, 5])
    expect(scopeOfChannel(limited, null).libraryIds).toEqual([3, 5])
    expect(scopeOfChannel(SHARED, null)).toEqual(SHARED)
  })
})

describe('changing one event', () => {
  it('ends the preset and keeps every other level', () => {
    const before = preset('requests_and_problems')
    const after = withLevel(before, SHARED, 'scanning', 'all')

    expect(after.preset).toBe('custom')
    expect(channelLevel(after, 'scanning')).toBe('all')
    expect(channelLevel(after, 'metadata')).toBe(channelLevel(before, 'metadata'))
    expect(listedRequestEvents(after, SHARED)).toEqual(listedRequestEvents(before, SHARED))
  })

  it('keeps what a preset includes beside the levels', () => {
    const after = withLevel(preset('everything'), SHARED, 'scanning', 'off')

    expect(after.newBooks).toBe('all')
    expect(after.requestEvents).toEqual(CHANNEL_REQUEST_EVENTS)
  })

  it('sets new books to all libraries, to some, or to none, and finds the preset again', () => {
    const before = preset('requests_and_problems')
    const some = withNewBooks(before, SHARED, [3, 5])

    expect(some).toMatchObject({ preset: 'custom', newBooks: [3, 5], requestEvents: before.requestEvents, levels: before.levels })
    expect([before, some, withNewBooks(some, SHARED, 'off')].map(newBooksLevel)).toEqual(['all', 'all', 'off'])
    expect(withLevel(some, SHARED, 'scanning', 'all').newBooks).toEqual([3, 5])
    expect(withNewBooks(some, SHARED, 'all')).toEqual(before)
  })

  it('finds the preset again when the change is taken back', () => {
    const before = preset('requests_and_problems')
    const there = withLevel(before, SHARED, 'scanning', 'off')

    expect(withLevel(there, SHARED, 'scanning', 'problems')).toEqual(before)
  })

  it('switches single request events, in the order they are listed', () => {
    const none = CHANNEL_REQUEST_EVENTS.reduce((events, event) => withRequestEvent(events, SHARED, event, false), preset('problems'))
    const two = withRequestEvent(withRequestEvent(none, SHARED, 'book_request_failed', true), SHARED, 'book_request_submitted', true)

    expect(listedRequestEvents(none, SHARED)).toEqual([])
    expect(two.requestEvents).toEqual(['book_request_submitted', 'book_request_failed'])
  })
})

describe('channelSends', () => {
  it('sums up the presets', () => {
    expect(channelSends(preset('everything')).extent).toBe('everything')
    expect(channelSends(preset('problems')).extent).toBe('problems')
    expect(channelSends(preset('requests_and_problems'))).toMatchObject({
      extent: 'some',
      full: ['bookRequests', 'newBooks'],
      someRequests: false,
      newBooksIn: null,
      silent: [],
    })
  })

  it('tells some requests from all of them', () => {
    const events = withRequestEvent(preset('everything'), SHARED, 'book_request_approved', false)

    expect(channelSends(events)).toMatchObject({ extent: 'some', someRequests: true })
  })

  it('calls requests complete without those that needed no approval, but not everything', () => {
    const events = withRequestEvent(preset('everything'), SHARED, 'book_request_auto_approved', false)

    expect(channelSends(events)).toMatchObject({ extent: 'some', someRequests: false })
  })

  it('tells some libraries from all of them', () => {
    expect(channelSends(withNewBooks(preset('everything'), SHARED, [3, 5]))).toMatchObject({ extent: 'some', newBooksIn: 2 })
  })

  it('does not count new books among what is silent: nothing can go wrong with them', () => {
    const events = withNewBooks(preset('requests_and_problems'), SHARED, 'off')

    expect(channelSends(events)).toMatchObject({ extent: 'some', full: ['bookRequests'], silent: [] })
    expect(channelSends(preset('problems'))).toMatchObject({ extent: 'problems', silent: [] })
  })

  it('does not promise problems of the rest when something is off', () => {
    const events = withLevel(preset('requests_and_problems'), SHARED, 'scanning', 'off')

    expect(channelSends(events)).toMatchObject({ extent: 'some', silent: ['scanning'] })
    expect(channelSends(events).problems).not.toContain('scanning')
  })

  it('sends problems only as long as nothing is sent in full', () => {
    const events = withLevel(preset('problems'), SHARED, 'scanning', 'off')

    expect(channelSends(events)).toMatchObject({ extent: 'problems', silent: ['scanning'] })
    expect(channelSends(withLevel(events, SHARED, 'metadata', 'all')).extent).toBe('some')
  })

  it('says so when nothing is chosen', () => {
    const events = { preset: 'custom' as const, requestEvents: [], levels: {}, newBooks: 'off' as const }
    const quiet = SHARED.groups
      .flatMap((group) => group.offers)
      .reduce(
        (all, offer) => (offer === 'bookRequests' || offer === 'newBooks' ? all : withLevel(all, SHARED, offer, 'off')),
        events as ReturnType<typeof preset>,
      )

    expect(channelSends(quiet).extent).toBe('nothing')
  })
})

describe('the events of a reader', () => {
  const scopeOf = (...permissions: Permission[]) => personalEventScope({ isSuperuser: false, permissions, showBookRequests: true })
  const reader = scopeOf(Permission.BookRequestAccess, Permission.LibraryEditMetadata, Permission.LibraryGenerateReadAloud)
  const offers = (scope: typeof reader) => scope.groups.flatMap((group) => group.offers)

  it('lists only what the reader can hear of', () => {
    expect(offers(scopeOf())).not.toContain('bookRequests')
    expect(offers(scopeOf())).toContain('newBooks')
    expect(offers(reader)).toContain('bookRequests')
    expect(offers(reader)).toContain('achievements')
    expect(offers(reader)).not.toContain('scanning')
    expect(offers(scopeOf(Permission.ManageLibraries))).toContain('scanning')
    expect(offers(personalEventScope({ isSuperuser: false, permissions: [Permission.BookRequestAccess], showBookRequests: false }))).not.toContain(
      'bookRequests',
    )
  })

  it('lists everything once for somebody who may do everything', () => {
    const all = offers(personalEventScope({ isSuperuser: true, permissions: [], showBookRequests: true }))

    expect([...all].sort()).toEqual(['bookRequests', 'newBooks', ...channelLevelCategories('personal')].sort())
  })

  it('starts nobody with a preset that would send nothing', () => {
    expect(presetChoices(reader)).toEqual(['requests_and_problems', 'problems', 'everything'])
    expect(presetChoices(scopeOf(Permission.EmailSend))).toEqual(['problems', 'everything'])
    expect(presetChoices(scopeOf())).toEqual(['everything'])
  })

  it('has one level for the requests of a reader', () => {
    const start = presetEvents('requests_and_problems', reader)
    expect(requestLevel(start, reader)).toBe('all')

    const quiet = withRequestLevel(start, reader, 'off')
    expect(requestLevel(quiet, reader)).toBe('off')
    expect(channelLevel(quiet, 'bulkActions')).toBe(channelLevel(start, 'bulkActions'))
    expect(withNewBooks(withRequestLevel(quiet, reader, 'problems'), reader, 'off').preset).toBe('problems')
    expect(withRequestLevel(quiet, reader, 'all')).toEqual(start)
  })

  it('gives somebody who looks after requests every kind of news about them', () => {
    const manager = scopeOf(Permission.BookRequestAccess, Permission.ManageBookRequests)

    expect(presetEvents('requests_and_problems', manager).requestEvents).toContain('book_request_submitted')
    expect(sendsOf(presetEvents('everything', manager), manager).extent).toBe('everything')
  })

  it('never sends what its form does not list', () => {
    const events = withLevel(presetEvents('everything', reader), reader, 'bulkActions', 'off')

    const unlisted = channelLevelCategories('personal').filter((category) => !offers(reader).includes(category))
    expect(unlisted).toContain('scanning')
    expect(unlisted.filter((category) => channelLevel(events, category) !== 'off')).toEqual([])
  })

  it('still counts as problems only when something without problems is off', () => {
    const events = presetEvents('problems', reader)

    expect(channelLevel(events, 'achievements')).toBe('off')
    expect(sendsOf(events, reader).extent).toBe('problems')
    expect(sendsOf(presetEvents('requests_and_problems', reader), reader)).toMatchObject({ full: ['bookRequests', 'newBooks'], silent: [] })
    expect(sendsOf(presetEvents('everything', reader), reader).extent).toBe('everything')
  })
})
