import { beforeEach, describe, expect, it } from 'vitest'
import type { ChannelDelivery, ChannelDeliveryPage } from '@bookorbit/types'

import { channelDelivery } from '../testing/channel-fixtures'
import { channelsApi, deliveryPage as page, later, messages } from '../testing/channels-api'
import { useChannelDeliveries } from './useChannelDeliveries'

const ids = (items: readonly ChannelDelivery[]) => items.map((item) => item.id)

describe('useChannelDeliveries', () => {
  let api: ReturnType<typeof channelsApi>
  let log: ReturnType<typeof useChannelDeliveries>
  const lastQuery = () => api.deliveries.mock.lastCall![0]

  beforeEach(() => {
    api = channelsApi()
    log = useChannelDeliveries(api)
  })

  /** A server with these messages, newest first, which pages like the real one. */
  function holds(all: ChannelDelivery[]): void {
    api.deliveries.mockImplementation(({ limit, cursor }) => {
      const from = cursor === undefined ? 0 : all.findIndex((item) => item.id === cursor) + 1
      const items = all.slice(from, from + limit)
      return Promise.resolve(page(items, from + limit < all.length ? items.at(-1)!.id : null, all.length))
    })
  }

  describe('another list', () => {
    it('starts empty, and shows no message of the one before while it loads', async () => {
      holds(messages(1, 5))
      await log.load()
      const answer = later<ChannelDeliveryPage>()
      api.deliveries.mockReturnValueOnce(answer.promise)
      const showing = log.show('problems')

      expect(log.items.value).toEqual([])
      expect(log.loading.value).toBe(true)
      answer.resolve(page(messages(7, 1)))
      await showing
      expect(ids(log.items.value)).toEqual(['m7'])
      expect(log.loading.value).toBe(false)
    })

    it('is the one chosen last, whichever answer comes first', async () => {
      const slow = later<ChannelDeliveryPage>()
      api.deliveries.mockReturnValueOnce(slow.promise).mockResolvedValueOnce(page(messages(7, 1)))
      const first = log.show('problems')
      await log.show('waiting')
      slow.resolve(page(messages(1, 3)))
      await first

      expect(ids(log.items.value)).toEqual(['m7'])
      expect(log.loading.value).toBe(false)
    })

    it('gets nothing from a next page or a refresh of the one before', async () => {
      holds(messages(1, 30))
      await log.load()
      const [more, fresh] = [later<ChannelDeliveryPage>(), later<ChannelDeliveryPage>()]
      api.deliveries
        .mockReturnValueOnce(more.promise)
        .mockReturnValueOnce(fresh.promise)
        .mockResolvedValueOnce(page(messages(50, 1)))
      const late = [log.loadMore(), log.refresh()]
      await log.show('problems')
      more.resolve(page(messages(21, 10)))
      fresh.resolve(page(messages(1, 20)))
      await Promise.all(late)

      expect(ids(log.items.value)).toEqual(['m50'])
      expect(log.total.value).toBe(1)
      expect(log.loadingMore.value).toBe(false)
    })

    it('says why it could not be read, and is there after another try', async () => {
      api.deliveries.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(page(messages(1, 1)))
      await log.show('problems')
      expect(log.error.value).not.toBeNull()
      expect(log.loading.value).toBe(false)

      await log.load()
      expect(log.error.value).toBeNull()
      expect(log.items.value).toHaveLength(1)
    })

    it('starts with everything when one channel is chosen', async () => {
      await log.show('problems')
      await log.showChannel(4)
      expect(lastQuery()).toMatchObject({ filter: 'all', channelId: 4 })

      await log.showChannel(null)
      expect(lastQuery().channelId).toBeUndefined()
    })
  })

  describe('the next page', () => {
    it('goes on behind the last message', async () => {
      holds(messages(1, 30))
      await log.load()
      expect(log.hasMore.value).toBe(true)
      await log.loadMore()

      expect(lastQuery()).toMatchObject({ cursor: 'm20', limit: 20 })
      expect(ids(log.items.value)).toEqual(ids(messages(1, 30)))
      expect(log.hasMore.value).toBe(false)
    })

    it('is asked for once, however often it is clicked', async () => {
      holds(messages(1, 50))
      await log.load()
      await Promise.all([log.loadMore(), log.loadMore()])

      expect(api.deliveries).toHaveBeenCalledTimes(2)
      expect(log.items.value).toHaveLength(40)
    })

    it('says why it could not be read, and keeps the list', async () => {
      holds(messages(1, 30))
      await log.load()
      api.deliveries.mockRejectedValueOnce(new Error('offline'))
      await log.loadMore()
      expect(log.moreError.value).not.toBeNull()
      expect(log.items.value).toHaveLength(20)

      await log.loadMore()
      expect(log.moreError.value).toBeNull()
      expect(log.items.value).toHaveLength(30)
    })
  })

  describe('reading again', () => {
    it('puts new messages on top and loses no page below', async () => {
      holds(messages(1, 130))
      await log.load()
      for (let pages = 1; pages < 7; pages += 1) await log.loadMore()
      expect(log.items.value).toHaveLength(130)
      api.deliveries.mockClear()
      holds(messages(-2, 133))
      await log.refresh()

      expect(ids(log.items.value)).toEqual(ids(messages(-2, 133)))
      expect(api.deliveries).toHaveBeenCalledOnce()
      expect(log.hasMore.value).toBe(false)
    })

    it('brings a message up to date that waits far below, with 100 at a time', async () => {
      const waiting = messages(1, 150).map((item) => (item.id === 'm120' ? { ...item, status: 'waiting' as const } : item))
      holds(waiting)
      await log.load()
      for (let pages = 1; pages < 8; pages += 1) await log.loadMore()
      api.deliveries.mockClear()
      holds(messages(1, 150))
      await log.refresh()

      expect(log.items.value).toHaveLength(150)
      expect(log.items.value.every((item) => item.status === 'delivered')).toBe(true)
      expect(api.deliveries.mock.calls.every(([query]) => query.limit <= 100)).toBe(true)
    })

    it('keeps where the next page begins', async () => {
      holds(messages(1, 60))
      await log.load()
      holds(messages(-4, 65))
      await log.refresh()
      await log.loadMore()

      expect(ids(log.items.value)).toEqual(ids(messages(-4, 45)))
    })

    it('starts from the top when more arrived than it reads', async () => {
      holds(messages(1, 30))
      await log.load()
      holds(messages(-2000, 2030))
      await log.refresh()
      const known = ids(log.items.value)
      expect(known).toEqual(ids(messages(-2000, known.length)))

      await log.loadMore()
      expect(ids(log.items.value)).toEqual(ids(messages(-2000, known.length + 20)))
    })

    it('takes away what the log no longer has', async () => {
      holds(messages(1, 3))
      await log.load()
      holds([])
      await log.refresh()

      expect(log.items.value).toEqual([])
      expect(log.total.value).toBe(0)
    })

    it('says that it failed without taking the list away', async () => {
      holds(messages(1, 3))
      await log.load()
      api.deliveries.mockRejectedValueOnce(new Error('offline'))
      await log.refresh()
      expect(log.error.value).not.toBeNull()
      expect(log.items.value).toHaveLength(3)

      await log.refresh()
      expect(log.error.value).toBeNull()
    })
  })

  describe('a deleted channel', () => {
    it('does not stay the filter', async () => {
      await log.showChannel(4)
      await log.forgetChannel(4)

      expect(log.channelId.value).toBeNull()
      expect(lastQuery().channelId).toBeUndefined()
    })

    it('takes its messages along, and leaves another filter alone', async () => {
      holds([...messages(1, 1), ...messages(2, 1, { channelId: 4 })])
      await log.showChannel(1)
      const asking = later<ChannelDeliveryPage>()
      api.deliveries.mockReturnValueOnce(asking.promise)
      void log.forgetChannel(4)

      expect(ids(log.items.value)).toEqual(['m1'])
      expect(log.channelId.value).toBe(1)
    })
  })

  it('sends a message again and reads the log after it', async () => {
    await log.resend(channelDelivery({ id: 'd1' }))

    expect(api.resend).toHaveBeenCalledWith('d1')
    expect(api.deliveries).toHaveBeenCalledOnce()
  })

  it('lets the row go again when it cannot be sent', async () => {
    api.resend.mockRejectedValue(new Error('refused'))

    await expect(log.resend(channelDelivery())).rejects.toThrow('refused')
    expect(log.resendingIds.value.size).toBe(0)
  })
})
