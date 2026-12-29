import { describe, expect, it } from 'vitest'
import { Permission } from '@bookorbit/types'

import { ntfyService } from '../services/ntfy'
import { serviceDefinition } from '../services'
import { HOME_NTFY, SHARED_FORM, personalChannel, sharedChannel } from '../testing/channel-fixtures'
import { createRequest, destinationChange, nameProblem, newChannelDraft, refusedField, savedChannelDraft, updateRequest } from './channel-draft'
import { SHARED_EVENT_SCOPE, personalEventScope } from './channel-events'

const definition = serviceDefinition('ntfy')!
const channel = sharedChannel()

describe('requests made from the form', () => {
  it('creates a channel with everything in it', () => {
    const draft = {
      ...newChannelDraft(definition, SHARED_FORM, SHARED_EVENT_SCOPE),
      name: ' Home ',
      destination: { ...ntfyService.draft(null, SHARED_FORM), server: 'http://ntfy.home.test', topic: 'books' },
    }

    expect(createRequest('ntfy', definition, draft)).toEqual({
      service: 'ntfy',
      name: 'Home',
      events: draft.events,
      hideDetails: false,
      locale: 'en',
      openToReaders: false,
      ntfy: { server: 'http://ntfy.home.test', topic: 'books' },
    })
  })

  it('changes only what was changed', () => {
    const before = savedChannelDraft(definition, SHARED_FORM, channel)

    expect(updateRequest(definition, { ...before }, before, channel)).toEqual({})
    expect(updateRequest(definition, { ...before, name: 'Kitchen', hideDetails: true }, before, channel)).toEqual({
      name: 'Kitchen',
      hideDetails: true,
    })
  })

  it('leaves an unchanged destination out, so that a test is one of the saved channel', () => {
    const before = savedChannelDraft(definition, SHARED_FORM, channel)
    const moved = { ...before, destination: { ...before.destination, topic: 'other' } }

    expect(destinationChange(definition, { ...before, name: 'Kitchen' }, before, channel)).toEqual({})
    expect(destinationChange(definition, moved, before, channel)).toEqual({ ntfy: { server: 'https://ntfy.home.test', topic: 'other' } })
  })
})

describe('opening a shared channel to readers', () => {
  const before = savedChannelDraft(definition, SHARED_FORM, channel)
  const opened = (shared: Partial<NonNullable<typeof before.shared>>) => ({ ...before, shared: { ...before.shared!, ...shared } })

  it('says what readers are told only while it is open to them', () => {
    const readerConfig = { server: ' https://ntfy.phone.test ' }

    expect(updateRequest(definition, opened({ openToReaders: true, readerConfig }), before, channel)).toEqual({
      openToReaders: true,
      readerConfig: { server: 'https://ntfy.phone.test' },
    })
    expect(updateRequest(definition, opened({ readerConfig }), before, channel)).toEqual({})
  })
})

describe('a channel of a reader', () => {
  const reader = definition.sharing!.reader
  const context = { kind: 'personal' as const, channelId: null, shared: HOME_NTFY, username: 'maya' }
  const scope = personalEventScope({ isSuperuser: false, permissions: [Permission.EmailSend], showBookRequests: true })

  it('is made with the shared one and the part of the reader, and nothing an admin decides', () => {
    const draft = { ...newChannelDraft(reader, context, scope), name: 'My phone', destination: { topic: ' maya-books ' } }

    expect(createRequest('ntfy', reader, draft, 1)).toEqual({
      service: 'ntfy',
      sharedChannelId: 1,
      name: 'My phone',
      events: draft.events,
      hideDetails: false,
      ntfy: { topic: 'maya-books' },
    })
  })

  it('starts with problems only without access to requests', () => {
    expect(newChannelDraft(reader, context, scope).events.preset).toBe('problems')
  })

  it('changes the topic alone', () => {
    const saved = personalChannel()
    const before = savedChannelDraft(reader, context, saved)

    expect(before).not.toHaveProperty('shared')
    expect(updateRequest(reader, { ...before }, before, saved)).toEqual({})
    expect(updateRequest(reader, { ...before, destination: { topic: 'maya-new' } }, before, saved)).toEqual({ ntfy: { topic: 'maya-new' } })
  })

  it('says at the topic that somebody has it already', () => {
    expect(refusedField(reader, 'DESTINATION_TAKEN', 'topic')).toEqual({ topic: 'notificationChannels.form.problems.topicTaken' })
    expect(refusedField(definition, 'DESTINATION_TAKEN', 'topic')).toBeNull()
  })
})

describe('what is wrong with a field', () => {
  it('asks for a name', () => {
    const draft = newChannelDraft(definition, SHARED_FORM, SHARED_EVENT_SCOPE)

    expect(nameProblem({ ...draft, name: '  ' })).toHaveProperty('name')
    expect(nameProblem({ ...draft, name: 'x'.repeat(101) })).toHaveProperty('name')
    expect(nameProblem({ ...draft, name: 'Home' })).toEqual({})
  })

  it('puts the refusal of the server at the field it names', () => {
    expect(refusedField(definition, 'SECRET_REQUIRED', 'token')).toEqual({ token: 'notificationChannels.form.problems.secretAgain' })
    expect(refusedField(serviceDefinition('webhook')!, 'ADDRESS_NOT_ALLOWED', 'url')).toEqual({
      url: 'notificationChannels.form.problems.addressNotAllowed',
    })
    expect(refusedField(serviceDefinition('webhook')!, 'ADDRESS_NOT_PUBLIC', 'url')).toEqual({
      url: 'notificationChannels.form.problems.addressNotPublic',
    })
    expect(refusedField(definition, 'CHANNEL_INVALID', 'name')).toEqual({ name: 'notificationChannels.form.problems.nameMissing' })
    expect(refusedField(definition, 'CHANNEL_INVALID', 'topic')).toEqual({ topic: 'notificationChannels.form.problems.topicInvalid' })
  })

  it('leaves everything else to the message above the buttons', () => {
    expect(refusedField(definition, 'CHANNEL_LIMIT_REACHED', undefined)).toBeNull()
    expect(refusedField(definition, 'CHANNEL_INVALID', 'ntfy')).toBeNull()
    expect(refusedField(definition, 'CHANNEL_INVALID', 'headers')).toBeNull()
    expect(refusedField(definition, 'TEST_LIMIT_REACHED', 'topic')).toBeNull()
  })
})
