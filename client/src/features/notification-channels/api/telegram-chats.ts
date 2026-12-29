import type { ChannelKind, ChannelTelegramLink, ChannelTelegramLinkCheck, TelegramChats, TelegramChatsRequest } from '@bookorbit/types'

import { apiJson, jsonBody } from '@/lib/api-json'

const BASES: Record<ChannelKind, string> = {
  shared: '/api/v1/notification-channels/shared',
  personal: '/api/v1/notification-channels/mine',
}

/** Every chat a bot was written to lately. Only for whoever has its token, typed or saved. */
export const findTelegramChats = (kind: ChannelKind, request: TelegramChatsRequest): Promise<TelegramChats> =>
  apiJson(`${BASES[kind]}/telegram/chats`, jsonBody('POST', request), 'notificationChannels.failures.look')

/** A link that opens the bot of a shared channel, and tells it whose chat it is. */
export const createTelegramLink = (channelId: number): Promise<ChannelTelegramLink> =>
  apiJson(`${BASES.personal}/${channelId}/telegram-link`, { method: 'POST' }, 'notificationChannels.failures.link')

export const checkTelegramLink = (channelId: number): Promise<ChannelTelegramLinkCheck> =>
  apiJson(`${BASES.personal}/${channelId}/telegram-link/check`, { method: 'POST' }, 'notificationChannels.failures.look')
