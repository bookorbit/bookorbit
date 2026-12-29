import { describe, expect, it } from 'vitest'

import { SHARED_FORM, webhookChannel } from '../testing/channel-fixtures'
import { asksHeadersAgain, headerFault, newHeader, newSigningSecret, webhookService, type WebhookDraft } from './webhook'

const saved = webhookChannel()
const PROBLEMS = 'notificationChannels.form.problems'
const typed = (value: string) => ({ keep: false, value })

function withHeaders(...headers: [name: string, value: string][]): WebhookDraft {
  return { ...webhookService.draft(null, SHARED_FORM), headers: headers.map(([name, value], key) => ({ key, name, value: typed(value) })) }
}

describe('webhookService', () => {
  it('makes a signing secret of 32 bytes, a new one each time', () => {
    const secret = newSigningSecret()

    expect(secret).toMatch(/^whsec_/)
    expect(atob(secret.slice('whsec_'.length))).toHaveLength(32)
    expect(newSigningSecret()).not.toBe(secret)
  })

  it('starts a new channel with a secret and asks only for the address', () => {
    const draft = webhookService.draft(null, SHARED_FORM)

    expect(webhookService.check(draft, null)).toEqual({ url: `${PROBLEMS}.urlMissing` })
    expect(webhookService.input({ ...draft, url: typed('http://home.test/hook') }, null)).toEqual({
      webhook: { url: 'http://home.test/hook', signingSecret: draft.signingSecret.value, headers: [] },
    })
  })

  it('sends only the names of what stays as it was saved', () => {
    const draft = webhookService.draft(saved, SHARED_FORM)

    expect(webhookService.check(draft, saved)).toEqual({})
    expect(webhookService.input(draft, saved)).toEqual({ webhook: { headers: [{ name: 'X-Room' }] } })
  })

  it('sends a text of its own only when it changed, and null to go back to the standard one', () => {
    const own = webhookChannel({ webhook: { ...saved.webhook!, bodyTemplate: '{"text": "{{title}}"}' } })
    const start = webhookService.draft(own, SHARED_FORM)
    const template = (draft: WebhookDraft, channel: typeof saved | null) => webhookService.input(draft, channel).webhook?.bodyTemplate

    expect(start.body).toEqual({ own: true, text: '{"text": "{{title}}"}' })
    expect(webhookService.input(start, own).webhook).not.toHaveProperty('bodyTemplate')
    expect(template({ ...start, body: { own: true, text: '{}' } }, own)).toBe('{}')
    expect(template({ ...start, body: { ...start.body, own: false } }, own)).toBeNull()

    const fresh = webhookService.draft(null, SHARED_FORM)
    expect(webhookService.input(fresh, null).webhook).not.toHaveProperty('bodyTemplate')
    expect(webhookService.input({ ...fresh, body: { own: false, text: '{}' } }, null).webhook).not.toHaveProperty('bodyTemplate')
    expect(template({ ...fresh, body: { own: true, text: '{}' } }, null)).toBe('{}')
  })

  it('takes a text of its own only when it is right, and does not look at one that is not used', () => {
    const draft = webhookService.draft(saved, SHARED_FORM)
    const problems = (own: boolean, text: string) => webhookService.check({ ...draft, body: { own, text } }, saved)

    expect(problems(true, '{"text": "{{title}}"}')).toEqual({})
    expect(problems(true, '{"text": "{{titel}}"}')).toEqual({ bodyTemplate: `${PROBLEMS}.bodyInvalid` })
    expect(problems(true, '')).toEqual({ bodyTemplate: `${PROBLEMS}.bodyInvalid` })
    expect(problems(false, '{')).toEqual({})
  })

  it('asks for every secret again with a new address', () => {
    const draft = { ...webhookService.draft(saved, SHARED_FORM), url: typed('https://elsewhere.test/hook') }

    expect(webhookService.check(draft, saved)).toEqual({
      signingSecret: `${PROBLEMS}.signingSecretMissing`,
      headers: `${PROBLEMS}.headerValueMissing`,
    })
  })

  it('asks for the value of a header whose name was changed', () => {
    const draft = webhookService.draft(saved, SHARED_FORM)
    const renamed = { ...draft, headers: [{ ...draft.headers[0]!, name: 'X-Floor' }] }

    expect(headerFault(renamed, saved)).toEqual({ key: 1, part: 'value', problem: `${PROBLEMS}.headerValueMissing` })
  })

  it.each([
    [withHeaders(['', 'a']), 'name', 'headerNameMissing'],
    [withHeaders(['My header', 'a']), 'name', 'headerNameInvalid'],
    [withHeaders(['webhook-id', 'a']), 'name', 'headerReserved'],
    [withHeaders(['X-Room', 'a'], ['x-room', 'b']), 'name', 'headerTwice'],
    [withHeaders(['X-Room', '']), 'value', 'headerValueMissing'],
    [withHeaders(['X-Room', 'k\u{1f600}']), 'value', 'headerValueInvalid'],
    [withHeaders(['X-Room', 'a\nb']), 'value', 'headerValueInvalid'],
  ])('finds the header that is not right', (draft, part, problem) => {
    expect(headerFault(draft, null)).toMatchObject({ part, problem: `${PROBLEMS}.${problem}` })
  })

  it('lets a header carry an accent', () => {
    expect(headerFault(withHeaders(['X-Room', 'K\u00fcche']), null)).toBeNull()
  })

  it('knows when a saved value is asked for again', () => {
    const draft = webhookService.draft(saved, SHARED_FORM)
    const moved = { ...draft, url: typed('https://elsewhere.test/hook') }
    const filled = { ...moved, headers: [{ ...moved.headers[0]!, value: typed('kitchen') }] }

    expect([draft, moved, filled].map((item) => asksHeadersAgain(item, saved))).toEqual([false, true, false])
  })

  it('gives every header a key of its own, also after one was removed', () => {
    const first = newHeader([])
    const second = newHeader([first])

    expect(newHeader([second]).key).not.toBe(second.key)
  })
})
