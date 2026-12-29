import { describe, expect, it } from 'vitest'

import { SHARED_FORM, sharedChannel } from '../testing/channel-fixtures'
import { isPublicNtfy, canKeepNtfyToken, ntfyService } from './ntfy'

const saved = sharedChannel()
const PROBLEMS = 'notificationChannels.form.problems'

describe('ntfyService', () => {
  it('asks a new channel for a server and a topic, and not for a token', () => {
    const draft = ntfyService.draft(null, SHARED_FORM)

    expect(ntfyService.check(draft, null)).toEqual({ server: `${PROBLEMS}.serverMissing`, topic: `${PROBLEMS}.topicMissing` })
    expect(ntfyService.input({ ...draft, server: ' http://ntfy.home.test ', topic: ' books ' }, null)).toEqual({
      ntfy: { server: 'http://ntfy.home.test', topic: 'books' },
    })
  })

  it('refuses what is no address and no topic', () => {
    const draft = { ...ntfyService.draft(null, SHARED_FORM), server: 'ntfy.home.test', topic: 'my books' }

    expect(ntfyService.check(draft, null)).toEqual({ server: `${PROBLEMS}.addressInvalid`, topic: `${PROBLEMS}.topicInvalid` })
  })

  it('leaves a saved token out, so that the server keeps it', () => {
    const draft = { ...ntfyService.draft(saved, SHARED_FORM), topic: 'other' }

    expect(ntfyService.input(draft, saved)).toEqual({ ntfy: { server: 'https://ntfy.home.test', topic: 'other' } })
  })

  it('replaces a saved token, and takes it away only when that was chosen', () => {
    const draft = ntfyService.draft(saved, SHARED_FORM)

    expect(ntfyService.input({ ...draft, token: { keep: false, value: 'tk_new' } }, saved).ntfy).toHaveProperty('token', 'tk_new')
    expect(ntfyService.input({ ...draft, token: { keep: false, value: '', none: true } }, saved).ntfy).toHaveProperty('token', null)
    const emptied = { ...draft, token: { keep: false, value: ' ' } }
    expect(ntfyService.check(emptied, saved)).toEqual({ token: `${PROBLEMS}.tokenAgain` })
    expect(ntfyService.input(emptied, saved).ntfy).not.toHaveProperty('token')
  })

  it.each(['https://elsewhere.test', 'http://ntfy.home.test'])('asks for the token again for %s', (server) => {
    const draft = { ...ntfyService.draft(saved, SHARED_FORM), server }

    expect(canKeepNtfyToken(draft, saved)).toBe(false)
    expect(ntfyService.check(draft, saved)).toEqual({ token: `${PROBLEMS}.tokenAgain` })
    expect(ntfyService.check({ ...draft, token: { keep: false, value: 'tk_new' } }, saved)).toEqual({})
    expect(ntfyService.check({ ...draft, token: { keep: false, value: '', none: true } }, saved)).toEqual({})
  })

  it('keeps the token for the same server written another way, and asks nothing where none was saved', () => {
    const draft = ntfyService.draft(saved, SHARED_FORM)
    const open = sharedChannel({ ntfy: { server: 'https://ntfy.home.test', topic: 'bookorbit', hasSecret: false } })

    expect(ntfyService.check({ ...draft, server: 'https://ntfy.home.test/' }, saved)).toEqual({})
    expect(ntfyService.check({ ...ntfyService.draft(open, SHARED_FORM), server: 'https://elsewhere.test' }, open)).toEqual({})
  })

  it('knows the public server, however it is written', () => {
    expect(isPublicNtfy('https://ntfy.sh/')).toBe(true)
    expect(isPublicNtfy('https://NTFY.sh')).toBe(true)
    expect(isPublicNtfy('https://ntfy.sh.home.test')).toBe(false)
    expect(isPublicNtfy('')).toBe(false)
  })

  it('points at the token when the topic is protected', () => {
    expect(ntfyService.testProblem?.('forbidden')).toEqual({ token: `${PROBLEMS}.tokenRefused` })
    expect(ntfyService.testProblem?.('timed_out')).toEqual({})
  })

  it('says where it goes without the scheme', () => {
    expect(ntfyService.place(saved)).toEqual(['ntfy.home.test', 'bookorbit'])
  })
})
