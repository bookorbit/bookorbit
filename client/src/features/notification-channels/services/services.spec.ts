import { describe, expect, it } from 'vitest'

import en from '@/locales/en.json'
import { SHARED_FORM, emailChannel, ownEmailChannel, sharedChannel, telegramChannel } from '../testing/channel-fixtures'
import { appriseService, appriseSharing } from './apprise'
import type { ChannelFormRules } from './channel-service'
import { discordService } from './discord'
import { emailService, emailSharing, isEmailAddress } from './email'
import { CHANNEL_SERVICE_DEFINITIONS } from './index'
import { pushoverService, pushoverSharing } from './pushover'
import { telegramService, telegramSharing } from './telegram'

const PROBLEMS = 'notificationChannels.form.problems'
const typed = (value: string) => ({ keep: false, value })
const words = (key: string) => key.split('.').reduce<unknown>((part, name) => (part as Record<string, unknown> | undefined)?.[name], en)
const discord = sharedChannel({ service: 'discord', ntfy: undefined, discord: { hasSecret: true } })
const pushover = sharedChannel({ service: 'pushover', ntfy: undefined, pushover: { hasSecret: true } })
const apprise = sharedChannel({
  service: 'apprise',
  ntfy: undefined,
  apprise: { server: 'https://apprise.home.test', tags: 'books', username: 'sam', hasSecret: true, hasPassword: true },
})

describe('every service', () => {
  it.each(Object.entries(CHANNEL_SERVICE_DEFINITIONS))('%s says what it has to say in the catalog', (id, service) => {
    const own: ChannelFormRules[] = [service, ...(service.sharing ? [service.sharing.reader] : [])]
    const keys = own.flatMap((rules) => [
      ...Object.values(rules.refused),
      ...Object.values(rules.taken ?? {}),
      ...(rules.arrivedHint ? [rules.arrivedHint] : []),
      ...(['gone', 'unauthorized', 'forbidden', 'recipient_refused', 'not_found'] as const).flatMap((code) =>
        Object.values(rules.testProblem?.(code) ?? {}),
      ),
      ...Object.values(rules.check(rules.draft(null, SHARED_FORM), null)),
    ])
    const names = ['name', 'about', 'newTitle', ...(service.sharing ? ['offered', 'mayUse', 'openToReaders', 'openToReadersHint'] : [])]

    expect([...keys, ...names.map((name) => `notificationChannels.services.${id}.${name}`)].filter((key) => typeof words(key) !== 'string')).toEqual(
      [],
    )
  })
})

describe('Discord', () => {
  it('takes the address of a webhook only, and never shows it again', () => {
    const draft = discordService.draft(null, SHARED_FORM)
    const check = (value: string) => discordService.check({ url: typed(value) }, null)

    expect(discordService.check(draft, null)).toEqual({ url: `${PROBLEMS}.discordMissing` })
    expect(check('https://discord.com/api/webhooks/1/abc')).toEqual({})
    expect(check('https://discord.com/api/webhooks/1/abc?thread_id=77')).toEqual({})
    expect(check('https://discord.com.evil.test/api/webhooks/1/abc')).toEqual({ url: `${PROBLEMS}.discordInvalid` })
    expect(check('https://discord.com/api/webhooks/1/abc?thread_id=news')).toEqual({ url: `${PROBLEMS}.discordInvalid` })
    expect(discordService.place(discord)).toEqual(['discord.com'])
  })

  it('leaves a saved address out, and sends the one that replaces it', () => {
    const draft = discordService.draft(discord, SHARED_FORM)

    expect(discordService.check(draft, discord)).toEqual({})
    expect(discordService.input(draft, discord)).toEqual({ discord: {} })
    expect(discordService.input({ url: typed(' https://discord.com/api/webhooks/2/x ') }, discord)).toEqual({
      discord: { url: 'https://discord.com/api/webhooks/2/x' },
    })
    expect(discordService.check({ url: typed('') }, discord)).toEqual({ url: `${PROBLEMS}.discordMissing` })
  })
})

describe('Pushover', () => {
  const key = 'a1'.repeat(15)

  it('keeps each of its two keys alone', () => {
    const draft = pushoverService.draft(pushover, SHARED_FORM)

    expect(pushoverService.input(draft, pushover)).toEqual({ pushover: {} })
    expect(pushoverService.input({ ...draft, userKey: typed(key) }, pushover)).toEqual({ pushover: { userKey: key } })
    expect(pushoverService.check({ applicationToken: typed('short'), userKey: typed('') }, null)).toEqual({
      applicationToken: `${PROBLEMS}.pushoverInvalid`,
      userKey: `${PROBLEMS}.pushoverKeyMissing`,
    })
  })

  it('blames a reader for nothing but their own key', () => {
    expect(Object.keys(pushoverService.testProblem!('unauthorized'))).toEqual(['applicationToken'])
    expect(pushoverSharing.reader.testProblem!('unauthorized')).toEqual({})
    expect(Object.keys(pushoverSharing.reader.testProblem!('recipient_refused'))).toEqual(['userKey'])
  })
})

describe('Telegram', () => {
  const saved = telegramChannel()

  it('asks for the token first, and then for a chat', () => {
    const draft = telegramService.draft(null, SHARED_FORM)

    expect(telegramService.check(draft, null)).toEqual({ token: `${PROBLEMS}.botTokenMissing` })
    expect(telegramService.check({ ...draft, token: typed('hello') }, null)).toEqual({ token: `${PROBLEMS}.botTokenInvalid` })
    expect(telegramService.check({ ...draft, token: typed(`123456:${'x'.repeat(35)}`) }, null)).toEqual({ chatId: `${PROBLEMS}.chatMissing` })
  })

  it('sends the id of the chat, and the token only when it is new', () => {
    const draft = telegramService.draft(saved, SHARED_FORM)

    expect(telegramService.input(draft, saved)).toEqual({ telegram: { chatId: '-5' } })
    expect(telegramService.input({ ...draft, token: typed(' 9:new ') }, saved)).toEqual({ telegram: { token: '9:new', chatId: '-5' } })
    expect(telegramService.place(saved)).toEqual(['@our_books_bot', 'Family'])
  })

  it('has a reader send nothing: a chat is found, not named', () => {
    expect(telegramSharing.reader.input({}, null)).toEqual({ telegram: {} })
    expect(telegramSharing.readerPlace({ telegram: { chat: null } })).toEqual([])
  })
})

describe('email', () => {
  it('needs a mail server and between one and ten addresses', () => {
    const addresses = (count: number) => Array.from({ length: count }, (_, index) => `a${index}@example.com`)

    expect(emailService.check(emailService.draft(null, SHARED_FORM), null)).toEqual({
      mailServerId: `${PROBLEMS}.mailServerMissing`,
      addresses: `${PROBLEMS}.addressesMissing`,
    })
    expect(emailService.check({ mailServerId: 4, addresses: addresses(10) }, null)).toEqual({})
    expect(emailService.check({ mailServerId: 4, addresses: addresses(11) }, null)).toEqual({ addresses: `${PROBLEMS}.addressesTooMany` })
    expect(emailService.check({ mailServerId: 4, addresses: ['a@example.com', 'sam'] }, null)).toEqual({ addresses: `${PROBLEMS}.addressesInvalid` })
  })

  it.each([
    ['sam@example.com', true],
    ['sam+books@mail.example.co.uk', true],
    ['a@b.co, c@d.co', false],
    ['Sam <sam@example.com>', false],
    ['sam@example', false],
    [`${'a'.repeat(250)}@example.com`, false],
  ])('knows whether %s is one address', (value, expected) => {
    expect(isEmailAddress(value)).toBe(expected)
  })

  it('says how many more addresses there are, and answers with a bare number', () => {
    expect(emailService.place(emailChannel())).toEqual(['sam@example.com +1'])
    expect(emailService.place(emailChannel({ email: { mailServerId: 4, addresses: ['sam@example.com'] } }))).toEqual(['sam@example.com'])
    expect(emailService.answer!(503)).toBe('503')
  })

  it('gives a reader one address', () => {
    const saved = ownEmailChannel()
    const { reader } = emailSharing

    expect(reader.draft(saved, SHARED_FORM)).toEqual({ address: 'maya@example.com' })
    expect(reader.input({ address: ' maya@example.com ' }, saved)).toEqual({ email: { address: 'maya@example.com' } })
    expect(reader.check({ address: 'a@b.co,c@d.co' }, saved)).toEqual({ address: `${PROBLEMS}.emailInvalid` })
  })
})

describe('Apprise', () => {
  const draft = appriseService.draft(apprise, SHARED_FORM)

  it('sends a saved key and password to no other server', () => {
    expect(appriseService.check(draft, apprise)).toEqual({})
    expect(appriseService.input(draft, apprise)).toEqual({ apprise: { server: 'https://apprise.home.test', tags: 'books', username: 'sam' } })

    const moved = { ...draft, server: 'https://elsewhere.test' }
    expect(appriseService.check(moved, apprise)).toEqual({ key: `${PROBLEMS}.keyMissing`, password: `${PROBLEMS}.passwordAgain` })
    expect(appriseService.check({ ...draft, server: 'https://apprise.home.test/' }, apprise)).toEqual({})
  })

  it('takes the password away only when that was chosen', () => {
    const without = { ...draft, username: '', password: { keep: false, value: '', none: true } }

    expect(appriseService.check(without, apprise)).toEqual({})
    expect(appriseService.input(without, apprise).apprise).toHaveProperty('password', null)
    expect(appriseService.check({ ...draft, password: typed('') }, apprise)).toEqual({ password: `${PROBLEMS}.passwordAgain` })
    expect(appriseService.check({ ...draft, username: '' }, apprise)).toEqual({ username: `${PROBLEMS}.usernameMissing` })
  })

  it('takes tags as Apprise writes them, and a key without a path in it', () => {
    const check = (part: object) => appriseService.check({ ...draft, ...part }, apprise)

    expect(check({ tags: 'books, family admin' })).toEqual({})
    expect(check({ tags: 'books;rm' })).toEqual({ tags: `${PROBLEMS}.tagsInvalid` })
    expect(check({ key: typed('x/../../add/family') })).toEqual({ key: `${PROBLEMS}.keyInvalid` })
  })

  it('shows the server and not the key, and a reader neither', () => {
    expect(appriseService.place(apprise)).toEqual(['apprise.home.test'])
    expect(appriseSharing.readerPlace({ apprise: { hasSecret: true } })).toEqual([])
  })
})
