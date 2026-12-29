import { nextTick } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Permission, channelPresetEvents, type ChannelTestResult, type PersonalChannel, type SharedChannel } from '@bookorbit/types'

import { ApiError } from '@/lib/api-json'
import { SHARED_EVENT_SCOPE, personalEventScope } from '../lib/channel-events'
import type { NtfyDraft } from '../services/ntfy'
import type { WebhookDraft } from '../services/webhook'
import {
  HOME_MAIL,
  HOME_NTFY,
  OUR_BOT,
  channelDelivery,
  emailChannel,
  ownEmailChannel,
  ownTelegramChannel,
  ownWebhookChannel,
  personalChannel,
  sharedChannel,
  webhookChannel,
} from '../testing/channel-fixtures'
import { channelsApi, deliveryPage, later, myApi } from '../testing/channels-api'
import { useChannelEditor, type ChannelEditorEvents } from './useChannelEditor'

const PROBLEMS = 'notificationChannels.form.problems'
const good: ChannelTestResult = { ok: true, code: null, status: 200, host: 'ntfy.home.test', durationMs: 12, restarted: false }
const missing = () => new ApiError('Not found', 404, null, null)

type Events = Required<ChannelEditorEvents<SharedChannel>>
type Editor = ReturnType<typeof useChannelEditor<SharedChannel>>

describe('useChannelEditor', () => {
  let api: ReturnType<typeof channelsApi>
  let on: { [Key in keyof Events]: ReturnType<typeof vi.fn<Events[Key]>> }

  beforeEach(() => {
    api = channelsApi()
    on = {
      refused: vi.fn<() => void>(),
      restarted: vi.fn<(channel: SharedChannel) => void>(),
      gone: vi.fn<(channel: SharedChannel) => void>(),
      sharedClosed: vi.fn<() => void>(),
    }
  })
  afterEach(() => vi.useRealTimers())

  const editorOf = (): Editor =>
    useChannelEditor<SharedChannel>({ kind: 'shared', api, scope: () => SHARED_EVENT_SCOPE, username: () => 'admin' }, on)

  async function fill(editor: Editor, name: string, destination: Partial<NtfyDraft> = {}): Promise<void> {
    editor.draft.value!.name = name
    Object.assign(editor.draft.value!.destination, destination)
    await nextTick()
  }

  async function adding(): Promise<Editor> {
    const editor = editorOf()
    editor.add()
    editor.pick('ntfy')
    await nextTick()
    return editor
  }

  async function editing(channel: SharedChannel = sharedChannel()): Promise<Editor> {
    const editor = editorOf()
    await editor.edit(channel)
    await nextTick()
    return editor
  }

  describe('choosing a service', () => {
    it('finds everything as it was after going back and choosing the same one', async () => {
      const editor = await adding()
      await fill(editor, 'Home', { topic: 'books' })
      editor.changeService()
      editor.pick('ntfy')

      expect(editor.draft.value).toMatchObject({ name: 'Home', destination: { topic: 'books' } })
    })

    it('keeps the name and the events for another one, and nothing of where it goes', async () => {
      const editor = await adding()
      await fill(editor, 'Home', { topic: 'books' })
      editor.draft.value!.hideDetails = true
      editor.pick('webhook')

      expect(editor.draft.value).toMatchObject({ name: 'Home', hideDetails: true })
      expect(editor.draft.value!.destination).not.toHaveProperty('topic')
    })

    it('starts empty the next time', async () => {
      const editor = await adding()
      await fill(editor, 'Home')
      editor.close()
      editor.add()
      editor.pick('ntfy')

      expect(editor.draft.value!.name).toBe('')
    })
  })

  describe('testing', () => {
    it('needs no name', async () => {
      api.test.mockResolvedValue(good)
      const editor = await adding()
      await editor.test()
      expect(editor.problems.value).toEqual({ server: `${PROBLEMS}.serverMissing`, topic: `${PROBLEMS}.topicMissing` })
      expect(api.test).not.toHaveBeenCalled()

      await fill(editor, '', { server: 'http://ntfy.home.test', topic: 'books' })
      await editor.test()
      expect(api.test).toHaveBeenCalledWith({ service: 'ntfy', locale: 'en', ntfy: { server: 'http://ntfy.home.test', topic: 'books' } })
      expect(editor.testResult.value).toEqual(good)
    })

    it('forgets the answer as soon as the destination changes, and not for another name', async () => {
      api.test.mockResolvedValue(good)
      const editor = await editing()
      await editor.test()
      await fill(editor, 'Other name')
      expect(editor.testResult.value).not.toBeNull()

      await fill(editor, 'Other name', { topic: 'other' })
      expect(editor.testResult.value).toBeNull()
    })

    it('tests a saved channel as it is saved, starts it again and tells the page', async () => {
      api.test.mockResolvedValue({ ...good, restarted: true })
      const channel = sharedChannel({
        status: 'paused',
        pauseReason: 'forbidden',
        lastFailure: { responseStatus: 403, errorCode: 'forbidden' },
      })
      const editor = await editing(channel)
      await editor.test()

      expect(api.test).toHaveBeenCalledWith({ channelId: 1, service: 'ntfy', locale: 'en' })
      expect(editor.channel.value).toMatchObject({ status: 'active', pauseReason: null, lastFailure: null })
      expect(on.restarted).toHaveBeenCalledWith(channel)
    })

    it('marks the token when the service refused it', async () => {
      api.test.mockResolvedValue({ ...good, ok: false, status: 403, code: 'forbidden' })
      const editor = await editing()
      await editor.test()

      expect(editor.testFailed.value).toBe(true)
      expect(editor.problems.value).toEqual({ token: `${PROBLEMS}.tokenRefused` })
      expect(on.refused).not.toHaveBeenCalled()
    })

    it('takes an old failure away when it is tried again', async () => {
      api.test.mockRejectedValueOnce(new Error('offline'))
      const editor = await editing()
      await editor.test()
      expect(editor.failure.value).not.toBeNull()

      const answer = later<ChannelTestResult>()
      api.test.mockReturnValueOnce(answer.promise)
      const testing = editor.test()
      expect(editor.failure.value).toBeNull()
      answer.resolve(good)
      await testing
    })

    it('sends one message for two clicks', async () => {
      const answer = later<ChannelTestResult>()
      api.test.mockReturnValue(answer.promise)
      const editor = await editing()
      const tests = [editor.test(), editor.test()]
      answer.resolve(good)
      await Promise.all(tests)

      expect(api.test).toHaveBeenCalledOnce()
    })
  })

  describe('an answer to a test that comes late', () => {
    let answer: ReturnType<typeof later<ChannelTestResult>>
    let editor: Editor
    let testing: Promise<unknown>

    beforeEach(async () => {
      answer = later<ChannelTestResult>()
      api.test.mockReturnValueOnce(answer.promise)
      editor = await editing()
      testing = editor.test()
    })

    it('is not shown in the sheet of another channel', async () => {
      editor.close()
      await editor.edit(webhookChannel())
      expect(editor.testing.value).toBe(false)
      answer.resolve({ ...good, ok: false, status: 403, code: 'forbidden' })
      await testing

      expect(editor.testResult.value).toBeNull()
      expect(editor.problems.value).toEqual({})
    })

    it('does not end the test of another channel', async () => {
      editor.close()
      await editor.edit(webhookChannel())
      const second = later<ChannelTestResult>()
      api.test.mockReturnValueOnce(second.promise)
      const testingSecond = editor.test()
      answer.resolve(good)
      await testing
      expect(editor.testing.value).toBe(true)

      second.resolve({ ...good, status: 204 })
      await testingSecond
      expect(editor.testResult.value?.status).toBe(204)
    })

    it('fails without a word once the sheet is closed', async () => {
      editor.close()
      answer.reject(missing())
      await testing

      expect(editor.failure.value).toBeNull()
      expect(on.gone).not.toHaveBeenCalled()
    })

    it('says nothing about settings that changed meanwhile', async () => {
      await fill(editor, 'Home ntfy', { topic: 'other' })
      expect(editor.testing.value).toBe(false)
      answer.resolve(good)
      await testing

      expect(editor.testResult.value).toBeNull()
    })

    it('still tells the page that the channel runs again', async () => {
      editor.close()
      answer.resolve({ ...good, restarted: true })
      await testing

      expect(on.restarted).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }))
    })

    it('does not keep Save or Delete waiting', async () => {
      api.update.mockResolvedValue(sharedChannel({ name: 'Kitchen' }))
      await fill(editor, 'Kitchen')
      expect(await editor.save()).toMatchObject({ name: 'Kitchen' })
      expect(await editor.remove()).toMatchObject({ id: 1 })
      answer.resolve({ ...good, ok: false, status: 403, code: 'forbidden' })
      await testing

      expect(editor.testResult.value).toBeNull()
      expect(editor.problems.value).toEqual({})
    })
  })

  describe('saving', () => {
    it('names every field that is not right, and follows as they are filled', async () => {
      const editor = await adding()
      expect(await editor.save()).toBeNull()
      expect(Object.keys(editor.problems.value)).toEqual(['name', 'server', 'topic'])
      expect(on.refused).toHaveBeenCalledOnce()

      await fill(editor, 'Home', { topic: 'books' })
      expect(Object.keys(editor.problems.value)).toEqual(['server'])
    })

    it('takes the answer to the last test away when a field is not right', async () => {
      api.test.mockResolvedValue(good)
      const editor = await editing()
      await editor.test()
      await fill(editor, '')
      expect(editor.testResult.value).toEqual(good)
      await editor.save()

      expect(Object.keys(editor.problems.value)).toEqual(['name'])
      expect(editor.testResult.value).toBeNull()
    })

    it('sends only what changed, and saves the channel anew when nothing did', async () => {
      api.update.mockResolvedValue(sharedChannel({ name: 'Kitchen' }))
      const untouched = await editing()
      expect(await untouched.save()).toEqual(sharedChannel({ name: 'Kitchen' }))
      expect(api.update).toHaveBeenLastCalledWith(1, {})

      const editor = await editing()
      await fill(editor, 'Kitchen')
      editor.draft.value!.shared!.locale = 'de'
      await editor.save()
      expect(api.update).toHaveBeenLastCalledWith(1, { name: 'Kitchen', locale: 'de' })
    })

    it('shows a refusal at its field, and any other above the buttons', async () => {
      const editor = await editing()
      await fill(editor, 'Kitchen')
      api.update.mockRejectedValueOnce(new ApiError('no', 400, 'ADDRESS_NOT_ALLOWED', null, { field: 'server' }))
      await editor.save()
      expect(editor.problems.value).toEqual({ server: `${PROBLEMS}.addressNotAllowed` })
      expect(editor.failure.value).toBeNull()
      expect(on.refused).toHaveBeenCalledOnce()

      api.update.mockRejectedValueOnce(new ApiError('Too many', 409, 'CHANNEL_LIMIT_REACHED', null))
      await editor.save()
      expect(editor.failure.value).not.toBeNull()
      expect(editor.saving.value).toBe(false)
    })

    it('makes one channel for two clicks, and starts no test or removal meanwhile', async () => {
      const answer = later<SharedChannel>()
      api.update.mockReturnValue(answer.promise)
      const editor = await editing()
      await fill(editor, 'Kitchen')
      const saves = [editor.save(), editor.save()]
      expect([await editor.test(), await editor.remove()]).toEqual([null, null])
      answer.resolve(sharedChannel())
      await Promise.all(saves)

      expect(api.update).toHaveBeenCalledOnce()
      expect(api.test).not.toHaveBeenCalled()
      expect(api.remove).not.toHaveBeenCalled()
    })

    it('does nothing any more once the sheet closes, while its buttons can still be pressed', async () => {
      api.create.mockResolvedValue(sharedChannel())
      const editor = await adding()
      await fill(editor, 'Home', { server: 'https://ntfy.home.test', topic: 'books' })
      expect(await editor.save()).not.toBeNull()
      editor.close()
      expect(await editor.save()).toBeNull()
      expect(api.create).toHaveBeenCalledOnce()

      const old = await editing()
      old.close()
      expect(await old.remove()).toBeNull()
      expect(api.remove).not.toHaveBeenCalled()
    })

    it('never throws a saved token away without being told', async () => {
      api.update.mockResolvedValue(sharedChannel())
      const editor = await editing()
      await fill(editor, 'Home ntfy', { server: 'http://ntfy.home.test' })
      expect(await editor.save()).toBeNull()
      expect(editor.problems.value).toEqual({ token: `${PROBLEMS}.tokenAgain` })
      expect(api.update).not.toHaveBeenCalled()

      await fill(editor, 'Home ntfy', { token: { keep: false, value: '', none: true } })
      await editor.save()
      expect(api.update).toHaveBeenCalledWith(1, { ntfy: { server: 'http://ntfy.home.test', topic: 'bookorbit', token: null } })
    })
  })

  describe('opening a saved channel', () => {
    const lastDelivery = channelDelivery()

    it('does not wait long for its last messages', async () => {
      vi.useFakeTimers()
      api.deliveries.mockReturnValue(new Promise(() => {}))
      const editor = editorOf()
      const opening = editor.edit(sharedChannel({ lastDelivery }))
      await vi.advanceTimersByTimeAsync(300)
      await opening

      expect(editor.open.value).toBe(true)
      expect(editor.lastMessages.value).toEqual([lastDelivery])
    })

    it('opens with what is known when they cannot be read', async () => {
      api.deliveries.mockRejectedValue(new Error('offline'))
      const editor = await editing(sharedChannel({ lastDelivery }))

      expect(editor.open.value).toBe(true)
      expect(editor.lastMessages.value).toEqual([lastDelivery])
    })

    it('shows the channel that was opened last, whichever messages come first', async () => {
      const slow = later<ReturnType<typeof deliveryPage>>()
      api.deliveries.mockReturnValueOnce(slow.promise)
      const editor = editorOf()
      const first = editor.edit(sharedChannel({ lastDelivery }))
      await editor.edit(webhookChannel({ lastDelivery }))
      slow.resolve(deliveryPage([lastDelivery]))
      await first

      expect(editor.channel.value?.id).toBe(2)
      expect(editor.draft.value?.name).toBe('Home Assistant')
    })

    it('does not open over a new channel, or after it was closed', async () => {
      const slow = later<ReturnType<typeof deliveryPage>>()
      api.deliveries.mockReturnValue(slow.promise)
      const editor = editorOf()
      const late = [editor.edit(sharedChannel({ lastDelivery }))]
      editor.add()
      editor.pick('webhook')
      late.push(editor.edit(sharedChannel({ lastDelivery })))
      editor.close()
      slow.resolve(deliveryPage([]))
      await Promise.all(late)

      expect(editor.open.value).toBe(false)
      expect(editor.channel.value).toBeNull()
    })

    it.each([sharedChannel(), webhookChannel()])('starts without the result of the test before', async (next) => {
      api.test.mockResolvedValue({ ...good, ok: false, status: 403, code: 'forbidden' })
      const editor = await editing()
      await editor.test()
      editor.close()
      await editor.edit(next)
      await nextTick()

      expect(editor.testResult.value).toBeNull()
      expect(editor.problems.value).toEqual({})
    })

    it('is not changed until something is', async () => {
      const editor = await editing()
      expect(editor.isDirty.value).toBe(false)
      await fill(editor, 'Kitchen')
      expect(editor.isDirty.value).toBe(true)
    })

    it.each([webhookChannel(), null])('is not changed by what saving would leave out', async (saved) => {
      const editor = await (saved ? editing(saved) : adding())
      if (!saved) editor.pick('webhook')
      const draft = editor.draft.value!
      const destination = draft.destination as WebhookDraft
      const name = draft.name
      draft.destination = { ...destination, body: { own: true, text: '{"text": "a"}' } }
      expect(editor.isDirty.value).toBe(true)
      draft.destination = { ...destination, body: { own: false, text: '{"text": "a"}' } }
      draft.name = `${name} `
      draft.shared!.readerConfig = { server: 'https://ntfy.home.test' }
      expect(editor.isDirty.value).toBe(false)

      draft.destination = { ...destination, headers: [...destination.headers, { key: 9, name: 'X-Room', value: { keep: false, value: 'a' } }] }
      expect(editor.isDirty.value).toBe(true)
    })

    it('is changed by going back to the standard text of a channel that has one of its own', async () => {
      const own = webhookChannel({ webhook: { ...webhookChannel().webhook!, bodyTemplate: '{"text": "a"}' } })
      const editor = await editing(own)
      expect(editor.isDirty.value).toBe(false)
      const destination = editor.draft.value!.destination as WebhookDraft
      editor.draft.value!.destination = { ...destination, body: { ...destination.body, own: false } }
      expect(editor.isDirty.value).toBe(true)
    })
  })

  it('does not take what a form had to look up for a change, and keeps what was typed meanwhile', async () => {
    const editor = await editing(emailChannel())
    editor.settle({ mailServerId: null, addresses: ['sam@example.com'] })
    expect(editor.isDirty.value).toBe(false)

    editor.draft.value!.name = 'Kitchen'
    editor.settle({ mailServerId: 7, addresses: ['sam@example.com'] })
    expect(editor.isDirty.value).toBe(true)
    expect(editor.destinationChanged.value).toBe(false)
  })

  it('keeps no typed secret once the sheet is gone', async () => {
    const editor = await adding()
    await fill(editor, 'Home', { token: { keep: false, value: 'typed' } })
    editor.clear()
    expect(editor.draft.value).not.toBeNull()

    editor.close()
    editor.clear()
    expect(editor.draft.value).toBeNull()
  })

  it('keeps the sheet when a channel cannot be deleted', async () => {
    api.remove.mockRejectedValueOnce(new Error('refused'))
    const editor = await editing()
    expect(await editor.remove()).toBeNull()
    expect(editor.failure.value).not.toBeNull()

    expect(await editor.remove()).toMatchObject({ id: 1 })
  })

  it.each(['test', 'save', 'remove'] as const)('closes and says so when the channel is gone at "%s"', async (action) => {
    api.test.mockRejectedValue(missing())
    api.update.mockRejectedValue(missing())
    api.remove.mockRejectedValue(missing())
    const editor = await editing()
    await fill(editor, 'Kitchen')
    await editor[action]()

    expect(editor.open.value).toBe(false)
    expect(on.gone).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }))
  })

  describe('for a reader', () => {
    let mine: ReturnType<typeof myApi>
    const reader = personalEventScope({ isSuperuser: false, permissions: [Permission.EmailSend], showBookRequests: true })
    const other = { ...HOME_NTFY, channelId: 2, name: 'Other ntfy' }

    beforeEach(() => {
      mine = myApi()
    })
    const personalEditor = () => useChannelEditor<PersonalChannel>({ kind: 'personal', api: mine, scope: () => reader, username: () => 'maya' })

    it('adds a channel through a shared one with a topic and nothing else', async () => {
      mine.create.mockResolvedValue(personalChannel())
      const editor = personalEditor()
      editor.add()
      editor.pick('ntfy', HOME_NTFY)
      expect(editor.draft.value!.destination).toEqual({ topic: expect.stringMatching(/^maya-/) })
      editor.draft.value!.name = 'My phone'
      editor.draft.value!.destination = { topic: 'maya-books' }
      await editor.save()

      expect(mine.create).toHaveBeenCalledWith({
        service: 'ntfy',
        sharedChannelId: 1,
        name: 'My phone',
        events: channelPresetEvents('problems', 'personal'),
        hideDetails: false,
        ntfy: { topic: 'maya-books' },
      })
    })

    it('tests a new one through the shared channel, and a saved one by its own number', async () => {
      mine.test.mockResolvedValue({ ...good, host: null })
      const editor = personalEditor()
      editor.add()
      editor.pick('ntfy', HOME_NTFY)
      editor.draft.value!.destination = { topic: 'maya-books' }
      await editor.test()
      expect(mine.test).toHaveBeenLastCalledWith({ sharedChannelId: 1, service: 'ntfy', ntfy: { topic: 'maya-books' } })

      await editor.edit(personalChannel())
      await editor.test()
      expect(mine.test).toHaveBeenLastCalledWith({ channelId: 11, service: 'ntfy' })
    })

    it('starts again for another shared channel of the same service, and for one of their own', () => {
      const editor = personalEditor()
      editor.add()
      editor.pick('ntfy', HOME_NTFY)
      editor.draft.value!.name = 'My phone'
      editor.draft.value!.destination = { topic: 'maya-books' }
      editor.pick('ntfy', HOME_NTFY)
      expect(editor.draft.value!.destination).toEqual({ topic: 'maya-books' })

      editor.pick('ntfy', other)
      expect(editor.context.value.shared).toEqual(other)
      expect(editor.draft.value).toMatchObject({ name: 'My phone' })
      expect(editor.draft.value!.destination).not.toEqual({ topic: 'maya-books' })

      editor.pick('ntfy')
      expect(editor.usesShared.value).toBe(false)
      expect(editor.draft.value!.destination).toHaveProperty('server', '')
    })

    it('says at the topic when somebody has it', async () => {
      mine.update.mockRejectedValue(new ApiError('taken', 409, 'DESTINATION_TAKEN', null, { field: 'topic' }))
      const editor = personalEditor()
      await editor.edit(personalChannel())
      editor.draft.value!.destination = { topic: 'bookorbit' }
      await editor.save()

      expect(editor.problems.value).toEqual({ topic: `${PROBLEMS}.topicTaken` })
      expect(editor.failure.value).toBeNull()
    })

    it('tells the page when the shared channel was closed meanwhile, by a test or while saving', async () => {
      const closed = new ApiError('closed', 409, 'SHARED_CHANNEL_UNAVAILABLE', null)
      mine.test.mockRejectedValue(closed)
      mine.create.mockRejectedValue(closed)
      const sharedClosed = vi.fn<() => void>()
      const editor = useChannelEditor<PersonalChannel>({ kind: 'personal', api: mine, scope: () => reader, username: () => 'maya' }, { sharedClosed })
      editor.add()
      editor.pick('ntfy', HOME_NTFY)
      editor.draft.value!.name = 'My phone'
      await nextTick()
      await editor.test()
      expect(sharedClosed).toHaveBeenCalledTimes(1)
      await editor.save()

      expect(sharedClosed).toHaveBeenCalledTimes(2)
      expect(editor.failure.value).not.toBeNull()
      expect(editor.open.value).toBe(true)
    })

    it('still renames one whose shared channel is gone', async () => {
      mine.update.mockResolvedValue(personalChannel({ name: 'Old phone', sharedChannel: null }))
      const editor = personalEditor()
      await editor.edit(personalChannel({ sharedChannel: null }))
      expect(editor.baseGone.value).toBe(true)
      editor.draft.value!.name = 'Old phone'
      await editor.save()

      expect(mine.update).toHaveBeenCalledWith(11, { name: 'Old phone' })
    })

    describe('that has to be confirmed', () => {
      const adding = () => {
        const editor = personalEditor()
        editor.add()
        editor.pick('email', HOME_MAIL)
        editor.draft.value!.name = 'My mail'
        editor.draft.value!.destination = { address: 'maya@example.com' }
        return editor
      }

      it('goes on with the code after saving, and is not changed by that', async () => {
        const editor = adding()
        expect(editor.canTest.value).toBe(false)
        mine.create.mockResolvedValue(ownEmailChannel())
        const saved = (await editor.save())!

        expect(editor.goOnToConfirm(saved)).toBe(true)
        expect(editor.step.value).toBe('confirm')
        expect(editor.justSaved.value).toBe(true)
        expect(editor.isDirty.value).toBe(false)
        editor.confirmed(ownEmailChannel({ status: 'active', confirmed: true }))
        expect(editor.open.value).toBe(false)
      })

      it('has nothing to go on with when the address is confirmed, or the service asks for nothing', async () => {
        const editor = adding()
        expect(editor.goOnToConfirm(ownEmailChannel({ status: 'active', confirmed: true }))).toBe(false)
        editor.pick('ntfy', HOME_NTFY)
        expect(editor.goOnToConfirm(personalChannel({ status: 'unconfirmed', confirmed: false }))).toBe(false)
      })

      it('opens where it was left, without a second code', async () => {
        const editor = personalEditor()
        await editor.edit(ownEmailChannel(), 'confirm')

        expect(editor.step.value).toBe('confirm')
        expect(editor.justSaved.value).toBe(false)
        editor.backToForm()
        expect(editor.canTest.value).toBe(false)
      })

      it('opens in the form when the shared channel is gone, as there is nothing to confirm with', async () => {
        const editor = personalEditor()
        await editor.edit(ownEmailChannel({ sharedChannel: null }), 'confirm')

        expect(editor.step.value).toBe('form')
        expect(editor.canTest.value).toBe(false)
      })

      it('sends a test to a confirmed address, and to no other', async () => {
        const editor = personalEditor()
        await editor.edit(ownEmailChannel({ status: 'active', confirmed: true }))
        expect(editor.canTest.value).toBe(true)

        editor.draft.value!.destination = { address: 'somebody@example.com' }
        await nextTick()
        expect(editor.canTest.value).toBe(false)
      })

      it('keeps what was changed in the form while another chat is linked', async () => {
        const editor = personalEditor()
        const channel = ownTelegramChannel({ status: 'active', confirmed: true })
        await editor.edit(channel)
        editor.draft.value!.name = 'Kitchen'
        editor.startConfirming()
        expect(editor.step.value).toBe('confirm')
        editor.confirmed(channel)

        expect(editor.open.value).toBe(true)
        expect(editor.step.value).toBe('form')
        expect(editor.draft.value!.name).toBe('Kitchen')
      })

      it('says in the sheet when the shared channel was closed while confirming', async () => {
        const closed = vi.fn<() => void>()
        const editor = useChannelEditor<PersonalChannel>(
          { kind: 'personal', api: mine, scope: () => reader, username: () => 'maya' },
          { sharedClosed: closed },
        )
        editor.add()
        editor.pick('telegram', OUR_BOT)
        editor.goOnToConfirm(ownTelegramChannel())
        editor.refuse(new ApiError('It is not open to readers any more.', 409, 'SHARED_CHANNEL_UNAVAILABLE', null))

        expect(closed).toHaveBeenCalledOnce()
        expect(editor.failure.value).toBe('It is not open to readers any more.')
      })
    })

    it('has one of their own in the full form', async () => {
      const editor = personalEditor()
      await editor.edit(ownWebhookChannel())

      expect(editor.baseGone.value).toBe(false)
      expect(editor.draft.value!.destination).toHaveProperty('url')
    })
  })
})
