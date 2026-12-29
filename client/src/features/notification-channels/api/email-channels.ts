import type { ChannelCodeSent, ChannelMailServer, ChannelMailServers, PersonalChannel } from '@bookorbit/types'

import { apiJson, jsonBody } from '@/lib/api-json'

const BASE = '/api/v1/notification-channels'

export async function listMailServers(): Promise<ChannelMailServer[]> {
  const { servers } = await apiJson<ChannelMailServers>(`${BASE}/shared/mail-servers`, undefined, 'notificationChannels.failures.mailServers')
  return servers
}

/** To the address the channel is saved with. */
export const sendChannelCode = (channelId: number): Promise<ChannelCodeSent> =>
  apiJson(`${BASE}/mine/${channelId}/code`, { method: 'POST' }, 'notificationChannels.failures.code')

export const confirmChannel = (channelId: number, code: string): Promise<PersonalChannel> =>
  apiJson(`${BASE}/mine/${channelId}/confirm`, jsonBody('POST', { code }), 'notificationChannels.failures.confirm')
