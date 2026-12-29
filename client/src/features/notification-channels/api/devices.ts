import type { DeviceKey, ForgetDeviceRequest, PersonalChannel, SaveDeviceRequest } from '@bookorbit/types'

import { apiJson, apiSend, jsonBody } from '@/lib/api-json'

const BASE = '/api/v1/notification-channels/mine'
const FAILED = 'notificationChannels.services.web_push.failed'

export const findDeviceKey = (): Promise<DeviceKey> => apiJson(`${BASE}/device-key`, undefined, FAILED)

export const saveDevice = (request: SaveDeviceRequest): Promise<PersonalChannel> => apiJson(`${BASE}/device`, jsonBody('PUT', request), FAILED)

export const forgetDevice = (request: ForgetDeviceRequest): Promise<void> => apiSend(`${BASE}/device`, jsonBody('DELETE', request), FAILED)
