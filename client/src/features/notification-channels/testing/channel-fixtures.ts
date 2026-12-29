import {
  channelPresetEvents,
  type ChannelDelivery,
  type ChannelOfferedToReaders,
  type PersonalChannel,
  type PersonalChannelList,
  type SharedChannel,
  type SharedChannelList,
} from '@bookorbit/types'

import type { ChannelFormContext } from '../services'

export const SHARED_FORM: ChannelFormContext = { kind: 'shared', channelId: null, shared: null, username: 'admin' }

export function sharedChannel(overrides: Partial<SharedChannel> = {}): SharedChannel {
  return {
    id: 1,
    service: 'ntfy',
    name: 'Home ntfy',
    status: 'active',
    pauseReason: null,
    pausedAt: null,
    failingSince: null,
    nextAttemptAt: null,
    lastFailure: null,
    lastSuccessAt: null,
    events: channelPresetEvents('requests_and_problems', 'shared'),
    hideDetails: false,
    locale: 'en',
    openToReaders: false,
    readerConfig: {},
    skippedCount: 0,
    waitingCount: 0,
    undeliveredCount: 0,
    lastDelivery: null,
    createdAt: '2026-12-27T10:00:00.000Z',
    updatedAt: '2026-12-27T10:00:00.000Z',
    ntfy: { server: 'https://ntfy.home.test', topic: 'bookorbit', hasSecret: true },
    ...overrides,
  }
}

export function webhookChannel(overrides: Partial<SharedChannel> = {}): SharedChannel {
  return sharedChannel({
    id: 2,
    service: 'webhook',
    name: 'Home Assistant',
    ntfy: undefined,
    webhook: { host: 'home.test:8123', headerNames: ['X-Room'], hasSecret: true, bodyTemplate: null },
    ...overrides,
  })
}

export function emailChannel(overrides: Partial<SharedChannel> = {}): SharedChannel {
  return sharedChannel({
    id: 3,
    service: 'email',
    name: 'Household mail',
    ntfy: undefined,
    email: { mailServerId: 4, addresses: ['sam@example.com', 'maya@example.com'] },
    ...overrides,
  })
}

export function telegramChannel(overrides: Partial<SharedChannel> = {}): SharedChannel {
  return sharedChannel({
    id: 4,
    service: 'telegram',
    name: 'Family',
    ntfy: undefined,
    telegram: { bot: 'our_books_bot', chat: { id: '-5', name: 'Family', kind: 'group' }, hasSecret: true },
    ...overrides,
  })
}

/** What readers are told of "Home ntfy" once it is open to them. */
export const HOME_NTFY: ChannelOfferedToReaders = {
  channelId: 1,
  service: 'ntfy',
  name: 'Home ntfy',
  readerConfig: { server: 'https://ntfy.phone.test' },
}

/** A reader's channel through "Home ntfy". */
export function personalChannel(overrides: Partial<PersonalChannel> = {}): PersonalChannel {
  const { locale: _locale, openToReaders: _open, readerConfig: _config, ntfy: _ntfy, ...own } = sharedChannel()
  return {
    ...own,
    id: 11,
    name: 'My phone',
    events: channelPresetEvents('requests_and_problems', 'personal'),
    usesShared: true,
    confirmed: true,
    sharedChannel: HOME_NTFY,
    readerPart: { ntfy: { topic: 'maya-7f3kq9xd' } },
    ...overrides,
  }
}

export const HOME_MAIL: ChannelOfferedToReaders = { channelId: 3, service: 'email', name: 'Household mail', readerConfig: {} }
export const OUR_BOT: ChannelOfferedToReaders = { channelId: 4, service: 'telegram', name: 'Our bot', readerConfig: {} }

/** Through the mail server of the admin, and waiting for its code. */
export function ownEmailChannel(overrides: Partial<PersonalChannel> = {}): PersonalChannel {
  return personalChannel({
    id: 13,
    service: 'email',
    name: 'My mail',
    status: 'unconfirmed',
    confirmed: false,
    sharedChannel: HOME_MAIL,
    readerPart: { email: { address: 'maya@example.com' } },
    ...overrides,
  })
}

/** Through the bot of the admin, which was not started yet. */
export function ownTelegramChannel(overrides: Partial<PersonalChannel> = {}): PersonalChannel {
  return personalChannel({
    id: 14,
    service: 'telegram',
    name: 'My Telegram',
    status: 'unconfirmed',
    confirmed: false,
    sharedChannel: OUR_BOT,
    readerPart: { telegram: { chat: null } },
    ...overrides,
  })
}

/** One with a place of its own. */
export function ownWebhookChannel(overrides: Partial<PersonalChannel> = {}): PersonalChannel {
  return personalChannel({
    id: 12,
    service: 'webhook',
    name: 'My script',
    usesShared: false,
    sharedChannel: null,
    readerPart: undefined,
    webhook: { host: 'hooks.maya.test', headerNames: [], hasSecret: false, bodyTemplate: null },
    ...overrides,
  })
}

/** Alerts in a browser, by default in the one that asks. */
export function deviceChannel(overrides: Partial<PersonalChannel> = {}): PersonalChannel {
  return personalChannel({
    id: 15,
    service: 'web_push',
    name: 'Firefox (Linux)',
    usesShared: false,
    sharedChannel: null,
    readerPart: undefined,
    web_push: { thisDevice: true, installed: false, mobile: false },
    ...overrides,
  })
}

export function personalList(channels: PersonalChannel[], overrides: Partial<PersonalChannelList> = {}): PersonalChannelList {
  return {
    channels,
    services: ['webhook', 'ntfy'],
    offered: [HOME_NTFY],
    linkBase: 'https://books.home.test',
    deviceAlerts: true,
    maxChannels: 20,
    ...overrides,
  }
}

export function channelDelivery(overrides: Partial<ChannelDelivery> = {}): ChannelDelivery {
  return {
    id: 'd1',
    channelId: 1,
    event: 'book_request_submitted',
    facts: [
      {
        requestedBy: 'Maya',
        book: { title: 'Kidnapped', author: 'Robert Louis Stevenson' },
        request: { id: 3, status: 'pending', formats: ['ebook'] },
      },
    ],
    outOfSight: false,
    count: 1,
    recipient: null,
    status: 'delivered',
    tries: 1,
    responseStatus: 200,
    errorCode: null,
    createdAt: '2026-12-27T10:00:00.000Z',
    nextAttemptAt: null,
    held: false,
    finishedAt: '2026-12-27T10:00:01.000Z',
    ...overrides,
  }
}

export function channelList(channels: SharedChannel[], overrides: Partial<SharedChannelList> = {}): SharedChannelList {
  return { channels, services: ['webhook', 'ntfy'], linkBase: 'https://books.home.test', maxChannels: 50, ...overrides }
}
