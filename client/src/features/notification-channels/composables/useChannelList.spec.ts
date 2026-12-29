import { beforeEach, describe, expect, it } from 'vitest'
import type { ChannelTestResult, SharedChannelList } from '@bookorbit/types'

import { channelList, sharedChannel, webhookChannel } from '../testing/channel-fixtures'
import { channelsApi, later } from '../testing/channels-api'
import { useChannelList } from './useChannelList'

const good: ChannelTestResult = { ok: true, code: null, status: 200, host: 'ntfy.home.test', durationMs: 12, restarted: false }

describe('useChannelList', () => {
  let api: ReturnType<typeof channelsApi>
  beforeEach(() => {
    api = channelsApi()
    api.list.mockResolvedValue(channelList([sharedChannel(), webhookChannel()]))
  })

  it('offers only services it has a form for, phone and chat first', async () => {
    api.list.mockResolvedValue(channelList([], { services: ['webhook', 'web_push', 'discord', 'ntfy'] }))
    const shared = useChannelList(api)
    await shared.load()

    expect(shared.services.value).toEqual(['ntfy', 'discord', 'webhook'])
  })

  it('keeps what is on screen when it cannot be read again', async () => {
    const shared = useChannelList(api)
    await shared.load()
    api.list.mockRejectedValue(new Error('offline'))
    await shared.refresh()

    expect(shared.channels.value).toHaveLength(2)
    expect(shared.error.value).toBeNull()
  })

  it('shows the list once it can be read after all', async () => {
    api.list.mockRejectedValueOnce(new Error('offline'))
    const shared = useChannelList(api)
    await shared.load()
    expect(shared.error.value).not.toBeNull()
    await shared.refresh()

    expect(shared.error.value).toBeNull()
    expect(shared.channels.value).toHaveLength(2)
  })

  it('does not let an older answer undo a change', async () => {
    const shared = useChannelList(api)
    await shared.load()
    const answer = later<SharedChannelList>()
    api.list.mockReturnValue(answer.promise)
    const reading = shared.refresh()
    shared.put(sharedChannel({ name: 'Kitchen' }))
    answer.resolve(channelList([sharedChannel()]))
    await reading

    expect(shared.channels.value.map((channel) => channel.name)).toEqual(['Kitchen', 'Home Assistant'])
  })

  it('starts a paused channel again with the same switch', async () => {
    const paused = sharedChannel({ status: 'paused' })
    api.list.mockResolvedValue(channelList([paused]))
    api.update.mockResolvedValue(sharedChannel())
    const shared = useChannelList(api)
    await shared.load()
    expect(shared.paused.value).toHaveLength(1)
    await shared.setOn(paused, true)

    expect(api.update).toHaveBeenCalledWith(1, { status: 'active' })
    expect(shared.paused.value).toHaveLength(0)
    expect(shared.switchingIds.value.size).toBe(0)
  })

  it('lets the row go again when switching or testing fails', async () => {
    api.update.mockRejectedValue(new Error('refused'))
    api.test.mockRejectedValue(new Error('refused'))
    const shared = useChannelList(api)

    await expect(shared.setOn(sharedChannel(), false)).rejects.toThrow('refused')
    await expect(shared.test(sharedChannel())).rejects.toThrow('refused')
    expect([shared.switchingIds.value.size, shared.testingIds.value.size]).toEqual([0, 0])
  })

  it('tests two channels at once, each until its own answer', async () => {
    const [slow, quick] = [later<ChannelTestResult>(), later<ChannelTestResult>()]
    api.test.mockReturnValueOnce(slow.promise).mockReturnValueOnce(quick.promise)
    const shared = useChannelList(api)
    const first = shared.test(sharedChannel())
    const second = shared.test(webhookChannel())
    expect([...shared.testingIds.value]).toEqual([1, 2])

    quick.resolve(good)
    await second
    expect([...shared.testingIds.value]).toEqual([1])
    slow.resolve(good)
    await first
    expect(shared.testingIds.value.size).toBe(0)
  })

  it('reads the list again when a test started a channel', async () => {
    const shared = useChannelList(api)
    api.test.mockResolvedValue(good)
    await shared.test(sharedChannel())
    expect(api.list).not.toHaveBeenCalled()

    api.test.mockResolvedValue({ ...good, restarted: true })
    await shared.test(sharedChannel())
    expect(api.list).toHaveBeenCalledOnce()
  })

  it('says when no more channels fit', async () => {
    api.list.mockResolvedValue(channelList([sharedChannel()], { maxChannels: 1 }))
    const shared = useChannelList(api)
    expect(shared.isFull.value).toBe(false)
    await shared.load()

    expect(shared.isFull.value).toBe(true)
  })
})
