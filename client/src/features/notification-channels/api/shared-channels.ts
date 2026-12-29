import type { ChannelDelivery, ChannelDeliveryFilter, ChannelDeliveryPage, SharedChannel, SharedChannelList } from '@bookorbit/types'

import { apiJson, apiSend, jsonBody } from '@/lib/api-json'
import type { ChannelCalls } from './channel-calls'

export interface DeliveryQuery {
  filter: ChannelDeliveryFilter
  limit: number
  /** `nextCursor` of the page before. */
  cursor?: string
  channelId?: number
}

/** Only shared channels have a log. */
export interface SharedChannelsApi extends ChannelCalls<SharedChannel, SharedChannelList> {
  deliveries(query: DeliveryQuery): Promise<ChannelDeliveryPage>
  resend(deliveryId: string): Promise<ChannelDelivery>
}

const BASE = '/api/v1/notification-channels/shared'

export const sharedChannelsApi: SharedChannelsApi = {
  list: () => apiJson(BASE, undefined, 'notificationChannels.failures.load'),
  create: (request) => apiJson(BASE, jsonBody('POST', request), 'notificationChannels.failures.save'),
  update: (id, request) => apiJson(`${BASE}/${id}`, jsonBody('PATCH', request), 'notificationChannels.failures.save'),
  remove: (id) => apiSend(`${BASE}/${id}`, { method: 'DELETE' }, 'notificationChannels.failures.delete'),
  test: (request) => apiJson(`${BASE}/test`, jsonBody('POST', request), 'notificationChannels.failures.test'),
  deliveries({ filter, limit, cursor, channelId }) {
    const params = new URLSearchParams({ filter, limit: String(limit) })
    if (cursor !== undefined) params.set('cursor', cursor)
    if (channelId !== undefined) params.set('channelId', String(channelId))
    return apiJson(`${BASE}/deliveries?${params}`, undefined, 'notificationChannels.failures.log')
  },
  resend: (deliveryId) => apiJson(`${BASE}/deliveries/${deliveryId}/resend`, { method: 'POST' }, 'notificationChannels.failures.resend'),
}
