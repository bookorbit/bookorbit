import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent, h } from 'vue'
import { Permission, channelPresetEvents } from '@bookorbit/types'

import { activateI18nLocale, i18n } from '@/i18n'
import { SHARED_EVENT_SCOPE, channelSends, personalEventScope, presetEvents, withLevel, withNewBooks, withRequestEvent } from '../lib/channel-events'
import { HOME_NTFY, channelDelivery, ownWebhookChannel, personalChannel, sharedChannel, webhookChannel } from '../testing/channel-fixtures'
import { useChannelWords } from './useChannelWords'

function words(): ReturnType<typeof useChannelWords> {
  let result!: ReturnType<typeof useChannelWords>
  mount(
    defineComponent({
      setup() {
        result = useChannelWords()
        return () => h('div')
      },
    }),
  )
  return result
}

const preset = (id: Parameters<typeof channelPresetEvents>[0]) => channelPresetEvents(id, 'shared')
const texts = (channel: Parameters<ReturnType<typeof useChannelWords>['sendsLines']>[0]) =>
  words()
    .sendsLines(channel)
    .map((line) => line.text)

describe('useChannelWords', () => {
  beforeEach(async () => {
    await activateI18nLocale('en')
    vi.useFakeTimers({ now: new Date('2026-12-27T12:00:00'), toFake: ['Date'] })
  })
  afterEach(() => vi.useRealTimers())

  it('sums a message up in one line, and shortens a long title so that what happened stays readable', () => {
    const title = 'One Hundred Years of Solitude: A Novel in a New Translation'
    const approved = channelDelivery({ event: 'book_request_approved', facts: [{ book: { title } }] })

    expect(words().summary(channelDelivery())).toEqual({ full: 'Maya asked for Kidnapped', short: 'Maya asked for Kidnapped' })
    expect(words().summary(approved)).toEqual({ full: `${title} was approved`, short: 'One Hundred Years of Solitude… was approved' })
  })

  describe('what a channel sends', () => {
    it('has a line for each preset, and says how a service sends them', () => {
      expect(texts(sharedChannel({ events: preset('everything') }))).toEqual(['Everything', 'Several in a row arrive as one'])
      expect(texts(webhookChannel({ events: preset('everything') }))).toEqual(['Everything', 'Each event by itself'])
      expect(texts(sharedChannel())).toEqual(['Requests, new books', 'Problems in the rest'])
      expect(texts(sharedChannel({ events: preset('problems') }))).toEqual(['Problems only', 'Nothing else'])
    })

    it('names what is sent in full: two when they fit on one line, otherwise the first', () => {
      const requests = withNewBooks(preset('requests_and_problems'), SHARED_EVENT_SCOPE, 'off')
      const two = withLevel(requests, SHARED_EVENT_SCOPE, 'scanning', 'all')
      const some = withRequestEvent(two, SHARED_EVENT_SCOPE, 'book_request_approved', false)
      const long = withLevel(withLevel(preset('problems'), SHARED_EVENT_SCOPE, 'readAloud', 'all'), SHARED_EVENT_SCOPE, 'authorEnrichment', 'all')
      const three = withLevel(two, SHARED_EVENT_SCOPE, 'metadata', 'all')

      expect(texts(sharedChannel({ events: two }))).toEqual(['Requests, Library scanning', 'Problems in the rest'])
      expect(texts(sharedChannel({ events: some }))[0]).toBe('Some requests, Library scanning')
      expect(texts(sharedChannel({ events: long }))[0]).toMatch(/^[^,]+ and 1 more$/)
      expect(texts(sharedChannel({ events: three }))[0]).toBe('Requests and 2 more')
    })

    it('counts letters that are twice as wide as two', () => {
      const names = i18n.global.t('notificationChannels.sends.someRequests')
      const two = withRequestEvent(
        withLevel(withNewBooks(preset('requests_and_problems'), SHARED_EVENT_SCOPE, 'off'), SHARED_EVENT_SCOPE, 'scanning', 'all'),
        SHARED_EVENT_SCOPE,
        'book_request_approved',
        false,
      )
      const nameIt = (someRequests: string) => i18n.global.mergeLocaleMessage('en', { notificationChannels: { sends: { someRequests } } })
      try {
        nameIt('一部の本のリク')
        expect(texts(sharedChannel({ events: two }))[0]).toBe('一部の本のリク, Library scanning')
        nameIt('一部の本のリクエ')
        expect(texts(sharedChannel({ events: two }))[0]).toBe('一部の本のリクエ and 1 more')
      } finally {
        nameIt(names)
      }
    })

    it('says in how many libraries it looks for new books', () => {
      const onlyBooks = (newBooks: number[]) => withNewBooks(preset('problems'), SHARED_EVENT_SCOPE, newBooks)
      const some = withRequestEvent(preset('requests_and_problems'), SHARED_EVENT_SCOPE, 'book_request_approved', false)

      expect(texts(sharedChannel({ events: onlyBooks([3]) }))).toEqual(['New books in 1 library', 'Problems in the rest'])
      expect(texts(sharedChannel({ events: onlyBooks([3, 5]) }))[0]).toBe('New books in 2 libraries')
      expect(texts(sharedChannel({ events: withNewBooks(preset('requests_and_problems'), SHARED_EVENT_SCOPE, [3, 5]) }))[0]).toBe(
        'Requests and 1 more',
      )
      expect(texts(sharedChannel({ events: some }))[0]).toBe('Some requests, new books')
    })

    it('says where there is no word even of a problem', () => {
      const one = withLevel(preset('problems'), SHARED_EVENT_SCOPE, 'scanning', 'off')
      const several = (['metadata', 'authorEnrichment'] as const).reduce(
        (events, category) => withLevel(events, SHARED_EVENT_SCOPE, category, 'off'),
        one,
      )
      const problems = channelSends(several, SHARED_EVENT_SCOPE).problems.length

      expect(texts(sharedChannel({ events: one }))).toEqual(['Problems only', 'All but Library scanning'])
      expect(texts(sharedChannel({ events: several }))).toEqual(['Problems only', `In ${problems} of ${problems + 3} groups`])
      const requests = withLevel(preset('requests_and_problems'), SHARED_EVENT_SCOPE, 'scanning', 'off')
      expect(texts(sharedChannel({ events: requests }))[1]).toBe(`Problems in ${problems + 1} more`)
    })
  })

  it('calls the requests of a reader their own', () => {
    const reader = personalEventScope({
      isSuperuser: false,
      permissions: [Permission.BookRequestAccess, Permission.EmailSend],
      showBookRequests: true,
    })
    const lines = words().sendsLines(personalChannel({ events: presetEvents('requests_and_problems', reader) }), reader)

    expect(lines.map((line) => line.text)).toEqual(['My requests, new books', 'Problems in the rest'])
  })

  describe('where a channel goes', () => {
    it('names the shared channel a reader uses, and only their own part of it', () => {
      expect(words().place(personalChannel())).toEqual(['Home ntfy', 'maya-7f3kq9xd'])
      expect(words().place(personalChannel({ sharedChannel: null }))).toEqual(['maya-7f3kq9xd'])
    })

    it('is the address of one with a place of its own', () => {
      expect(words().place(ownWebhookChannel())).toEqual(['hooks.maya.test'])
      expect(words().place(sharedChannel())).toEqual(['ntfy.home.test', 'bookorbit'])
    })
  })

  it('does not promise a reader the home network', () => {
    expect(words().choiceAbout({ service: 'webhook', shared: null }, 'personal')).toBe('A signed call to an address on the internet.')
    expect(words().choiceAbout({ service: 'webhook', shared: null }, 'shared')).not.toBe('A signed call to an address on the internet.')
    expect(words().choiceAbout({ service: 'ntfy', shared: null }, 'personal')).toBe(words().choiceAbout({ service: 'ntfy', shared: null }, 'shared'))
    expect(words().choiceAbout({ service: 'ntfy', shared: HOME_NTFY }, 'personal')).toBe('Home ntfy. Pick a topic, nothing else to set up.')
  })

  describe('the answer of a service', () => {
    it('is the status, or a few words when there was none', () => {
      expect(words().answer({ responseStatus: 403, errorCode: 'forbidden' }, 'ntfy')).toBe('403 Forbidden')
      expect(words().answer({ responseStatus: null, errorCode: 'timed_out' }, 'ntfy')).toBe('Timed out')
      expect(words().answer({ responseStatus: null, errorCode: null }, 'ntfy')).toBe('')
    })

    it('stands beside a pause only when it was the reason for it', () => {
      const lastDelivery = channelDelivery({ status: 'failed', responseStatus: 403, errorCode: 'forbidden' })

      expect(words().pauseAnswer({ service: 'ntfy', lastDelivery, pauseReason: 'forbidden' })).toBe('403 Forbidden')
      expect(words().pauseAnswer({ service: 'ntfy', lastDelivery, pauseReason: 'timed_out' })).toBeNull()
    })

    it('has a sentence for a code of a newer server', () => {
      expect(words().problem('from_the_future' as never, 'ntfy')).toBe(words().problem(null, null))
    })

    it('is said in the words of the service, where it has better ones', () => {
      expect(words().problem('gone', 'discord')).toContain('The webhook or its thread was deleted in Discord')
      expect(words().problem('gone', 'ntfy')).toBe('The address no longer exists.')
      expect(words().problem('gone', null)).toBe('The address no longer exists.')
      expect(words().problem('timed_out', 'discord')).toBe('The service did not answer in time.')
    })

    it('is a bare number of a mail server, whose 503 is no "Service Unavailable"', () => {
      expect(words().answer({ responseStatus: 503, errorCode: 'server_error' }, 'email')).toBe('503')
      expect(words().answer({ responseStatus: 503, errorCode: 'server_error' }, 'ntfy')).toBe('503 Service Unavailable')
    })
  })

  describe('the line below the state', () => {
    const at = (time: string) => new Date(`2026-12-27T${time}`).toISOString()

    it('counts what waits, for its turn, for others or for the service', () => {
      const waiting = channelDelivery({ status: 'waiting', tries: 0 })
      const trouble = { failingSince: at('11:00:00'), nextAttemptAt: at('12:15:00') }

      expect(words().when(sharedChannel({ waitingCount: 1, lastDelivery: waiting }))).toBe('1 message waits')
      expect(words().when(sharedChannel({ waitingCount: 2, lastDelivery: { ...waiting, held: true } }))).toBe('2 messages wait')
      expect(words().when(sharedChannel({ ...trouble, waitingCount: 4 }))).toBe('4 messages wait')
    })

    it('gives the time of a pause today, and the day of an older one', () => {
      expect(words().when(sharedChannel({ status: 'paused', pausedAt: at('09:40:00') }))).toMatch(/^since 9:40\sAM$/)
      expect(words().when(sharedChannel({ status: 'paused', pausedAt: new Date('2026-12-24T09:40:00').toISOString() }))).toBe('since Dec 24')
    })

    it('counts the age of a channel without a message in days', () => {
      const added = (createdAt: string) => words().when(sharedChannel({ createdAt: new Date(createdAt).toISOString() }))

      expect(added('2026-12-27T00:05:00')).toBe('added today')
      expect(added('2026-12-26T23:55:00')).toBe('added yesterday')
      expect(added('2026-10-25T10:00:00')).toBe('added 2 months ago')
    })

    it('otherwise tells how long ago the last message was', () => {
      expect(words().when(sharedChannel({ lastDelivery: channelDelivery({ finishedAt: at('11:55:00') }) }))).toBe('5 minutes ago')
    })
  })
})
