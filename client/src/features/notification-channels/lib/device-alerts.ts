import type { ChannelEvents, ChannelRequestError, PersonalChannel, SaveDeviceRequest } from '@bookorbit/types'

import { ApiError } from '@/lib/api-json'
import { findDeviceKey, forgetDevice, saveDevice } from '../api/devices'
import { alone, endSubscription, findSubscription, readDeviceRecord, writeDeviceRecord } from './device-subscription'
import { isInstalled, isMobileDevice } from './device-support'

/** The first visit still loads what the offline pages need. */
const WORKER_WAIT_MS = 15_000

/** Why alerts are not on, when it was the browser that did not go along. */
export class DeviceRefusal extends Error {
  constructor(readonly reason: 'dismissed' | 'blocked' | 'notReady' | 'refused') {
    super(reason)
  }
}

/** Has to be called right in the click: browsers only ask then. */
async function askPermission(): Promise<void> {
  const answer = await Notification.requestPermission()
  if (answer !== 'granted') throw new DeviceRefusal(answer === 'denied' ? 'blocked' : 'dismissed')
}

/** There is none during development, and none that is ready while the first visit loads. */
async function readyWorker(): Promise<ServiceWorkerRegistration> {
  const late = new Promise<null>((resolve) => setTimeout(resolve, WORKER_WAIT_MS, null))
  const registration = await Promise.race([navigator.serviceWorker.ready, late])
  if (!registration) throw new DeviceRefusal('notReady')
  return registration
}

/** An address, and the key of the server it was made for. */
interface Address {
  subscription: PushSubscription
  serverKey: string
}

/** Always a new address: the one from before may belong to another account, or to another key. */
async function subscribe(userId: number): Promise<Address> {
  const { publicKey } = await findDeviceKey()
  const { pushManager } = await readyWorker()
  try {
    await endSubscription()
    const subscription = await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey })
    writeDeviceRecord((record) => (record.owner = userId))
    return { subscription, serverKey: publicKey }
  } catch {
    throw new DeviceRefusal('refused')
  }
}

async function knownAddress(): Promise<Address | null> {
  const subscription = await findSubscription()
  const key = subscription?.options.applicationServerKey
  return subscription && key ? { subscription, serverKey: base64url(key) } : null
}

function report({ subscription, serverKey }: Address, more: Pick<SaveDeviceRequest, 'channelId' | 'events'>): Promise<PersonalChannel> {
  const { keys } = subscription.toJSON()
  return saveDevice({
    endpoint: subscription.endpoint,
    keys: { p256dh: keys!.p256dh!, auth: keys!.auth! },
    serverKey,
    installed: isInstalled(),
    mobile: isMobileDevice(),
    ...more,
  })
}

function base64url(key: ArrayBuffer): string {
  return btoa(String.fromCharCode(...new Uint8Array(key)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '')
}

function remember(userId: number, { id }: PersonalChannel): void {
  writeDeviceRecord((record) => (record.channels[userId] = id))
}

export async function turnOnAlerts(userId: number, events: ChannelEvents, allowed: () => void): Promise<PersonalChannel> {
  await askPermission()
  allowed()
  return alone(async () => {
    const address = await subscribe(userId)
    const channelId = readDeviceRecord().channels[userId]
    try {
      const channel = await report(address, { events, ...(channelId === undefined ? {} : { channelId }) })
      remember(userId, channel)
      return channel
    } catch (reason) {
      await endSubscription().catch(() => undefined)
      throw reason
    }
  })
}

/** Its channel was deleted, so this browser has nothing to wait for any more. */
export function dropAlerts(userId: number): Promise<void> {
  return alone(async () => {
    writeDeviceRecord((record) => delete record.channels[userId])
    await endSubscription()
  })
}

/**
 * Once BookOrbit has started, or somebody has signed in: ends what is still on for another account, and
 * tells the server about an address, a key or a sign-in that is a new one.
 */
export function checkAlerts(userId: number, mayAskServer: boolean): Promise<void> {
  return alone(async () => {
    const { owner, channels } = readDeviceRecord()
    if (owner !== null && owner !== userId) {
      const endpoint = await endSubscription()
      // The server would find out with the next message, but that one is for somebody who is not here.
      if (endpoint && mayAskServer) await forgetDevice({ endpoint }).catch(() => undefined)
    }
    const channelId = channels[userId]
    if (channelId === undefined || !mayAskServer) return
    // The page about it says so, and what can be done.
    if (Notification.permission !== 'granted') return

    const known = readDeviceRecord().owner === userId ? await knownAddress() : null
    try {
      await reportAgain(userId, channelId, known)
    } catch (reason) {
      if (!(reason instanceof ApiError && reason.status === 404)) throw reason
      // Deleted on another device.
      writeDeviceRecord((record) => delete record.channels[userId])
      await endSubscription()
    }
  })
}

async function reportAgain(userId: number, channelId: number, known: Address | null): Promise<void> {
  try {
    remember(userId, await report(known ?? (await subscribe(userId)), { channelId }))
  } catch (reason) {
    if (!(reason instanceof ApiError && reason.errorCode === ('DEVICE_ADDRESS_OUTDATED' satisfies ChannelRequestError))) throw reason
    remember(userId, await report(await subscribe(userId), { channelId }))
  }
}
