import type { PersonalChannel, PersonalChannelList } from '@bookorbit/types'

import { apiJson, apiSend, jsonBody } from '@/lib/api-json'
import type { ChannelCalls } from './channel-calls'

export type MyChannelsApi = ChannelCalls<PersonalChannel, PersonalChannelList>

const BASE = '/api/v1/notification-channels/mine'

export const myChannelsApi: MyChannelsApi = {
  list: () => apiJson(BASE, undefined, 'notificationChannels.failures.loadMine'),
  create: (request) => apiJson(BASE, jsonBody('POST', request), 'notificationChannels.failures.save'),
  update: (id, request) => apiJson(`${BASE}/${id}`, jsonBody('PATCH', request), 'notificationChannels.failures.save'),
  remove: (id) => apiSend(`${BASE}/${id}`, { method: 'DELETE' }, 'notificationChannels.failures.delete'),
  test: (request) => apiJson(`${BASE}/test`, jsonBody('POST', request), 'notificationChannels.failures.test'),
}
