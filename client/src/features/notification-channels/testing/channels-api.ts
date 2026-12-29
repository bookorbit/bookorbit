import { vi } from 'vitest'
import type { ChannelDelivery, ChannelDeliveryPage } from '@bookorbit/types'

import type { SharedChannelsApi } from '../api/shared-channels'
import type { MyChannelsApi } from '../api/my-channels'
import { channelDelivery, channelList, personalList } from './channel-fixtures'

/** Every call of the page, none of them answered with anything but an empty list. */
export function channelsApi() {
  return {
    list: vi.fn<SharedChannelsApi['list']>(() => Promise.resolve(channelList([]))),
    create: vi.fn<SharedChannelsApi['create']>(),
    update: vi.fn<SharedChannelsApi['update']>(),
    remove: vi.fn<SharedChannelsApi['remove']>(() => Promise.resolve()),
    test: vi.fn<SharedChannelsApi['test']>(),
    deliveries: vi.fn<SharedChannelsApi['deliveries']>(() => Promise.resolve(deliveryPage([]))),
    resend: vi.fn<SharedChannelsApi['resend']>(),
  }
}

/** The same for a reader. There is no log. */
export function myApi() {
  return {
    list: vi.fn<MyChannelsApi['list']>(() => Promise.resolve(personalList([]))),
    create: vi.fn<MyChannelsApi['create']>(),
    update: vi.fn<MyChannelsApi['update']>(),
    remove: vi.fn<MyChannelsApi['remove']>(() => Promise.resolve()),
    test: vi.fn<MyChannelsApi['test']>(),
  }
}

export function deliveryPage(items: ChannelDelivery[], nextCursor: string | null = null, total = items.length): ChannelDeliveryPage {
  return { items, nextCursor, total, counts: { all: total, problems: 0, waiting: 0 } }
}

/** `m1` is the newest, and every further one a minute older. */
export function messages(from: number, count: number, overrides: Partial<ChannelDelivery> = {}): ChannelDelivery[] {
  return Array.from({ length: count }, (_, index) =>
    channelDelivery({
      id: `m${from + index}`,
      createdAt: new Date(Date.UTC(2026, 11, 27, 10) - (from + index) * 60_000).toISOString(),
      ...overrides,
    }),
  )
}

/** An answer that comes when the test says so. */
export function later<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}
