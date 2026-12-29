/**
 * What this browser knows about the alerts in it: whose they are, and which channel was whose. Signing
 * out needs this file, so it imports nothing.
 */
const STORAGE_KEY = 'bookorbit:device-alerts'
/** Signing out does not wait longer than this for the browser. */
const SIGN_OUT_WAIT_MS = 2_000

export interface DeviceRecord {
  /** Whose alerts arrive here now. Null once the browser has given its address up. */
  owner: number | null
  /** The channel each account had here, which goes on when that account signs in again. */
  channels: Record<number, number>
}

export function readDeviceRecord(): DeviceRecord {
  const record: DeviceRecord = { owner: null, channels: {} }
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as Partial<DeviceRecord> | null
    if (Number.isInteger(saved?.owner)) record.owner = saved!.owner!
    for (const [account, channelId] of Object.entries(saved?.channels ?? {})) {
      if (Number.isInteger(channelId)) record.channels[Number(account)] = channelId
    }
  } catch {
    // Storage can be switched off, or hold something else. Alerts work without it, until the next sign-in.
  }
  return record
}

export function writeDeviceRecord(change: (record: DeviceRecord) => void): void {
  const record = readDeviceRecord()
  change(record)
  try {
    if (record.owner === null && Object.keys(record.channels).length === 0) localStorage.removeItem(STORAGE_KEY)
    else localStorage.setItem(STORAGE_KEY, JSON.stringify(record))
  } catch {
    // As above.
  }
}

/** Tabs that start together must not take each other's address away. */
export function alone<T>(work: () => Promise<T>): Promise<T> {
  return navigator.locks ? navigator.locks.request('bookorbit-device-alerts', work) : work()
}

const findWorker = async () => ('serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration() : undefined)

/** Null where the browser has no push, or nobody turned alerts on. */
export async function findSubscription(): Promise<PushSubscription | null> {
  return (await (await findWorker())?.pushManager?.getSubscription()) ?? null
}

/** Chrome puts alerts on the screen one after another, some time after it has said that they are there. */
const untilShownMs = (alerts: number): number => 300 + 100 * alerts

/**
 * Chrome on Android leaves an alert on the screen that it has not shown itself since it was started, and
 * does not say so. Android ends it in the background all the time. One that takes the place of such an
 * alert can be closed, once it is there. Until then it names nobody.
 */
async function replaceOnAndroid(worker: ServiceWorkerRegistration, shown: Notification[]): Promise<void> {
  if (!/Android/.test(navigator.userAgent) || shown.length === 0) return
  await Promise.allSettled(shown.filter(({ tag }) => tag).map(({ tag }) => worker.showNotification('BookOrbit', { tag, silent: true })))
  await new Promise((resolve) => setTimeout(resolve, untilShownMs(shown.length)))
}

/** Those still on the screen name books and people, and whoever uses the browser next may be somebody else. */
async function closeShownAlerts(): Promise<void> {
  try {
    const worker = await findWorker()
    const shown = await worker?.getNotifications?.()
    if (!worker || !shown) return
    await replaceOnAndroid(worker, shown)
    shown.forEach((alert) => alert.close())
  } catch {
    // The address matters more, and is given up all the same.
  }
}

/** Gives the address up, and says which one it was. */
export async function endSubscription(): Promise<string | null> {
  const closing = closeShownAlerts()
  const subscription = await findSubscription()
  await subscription?.unsubscribe()
  await closing
  // One may have come in until then.
  if (subscription) await closeShownAlerts()
  writeDeviceRecord((record) => (record.owner = null))
  return subscription?.endpoint ?? null
}

/**
 * Before signing out, and whether or not the server can be reached: from here on nothing can arrive
 * for whoever was signed in. Never fails, and never keeps anybody from signing out.
 */
export async function endAlertsBeforeSignOut(): Promise<void> {
  await Promise.race([endSubscription().catch(() => undefined), new Promise((resolve) => setTimeout(resolve, SIGN_OUT_WAIT_MS))])
}

/**
 * The server has said that nobody is signed in here: the sign-in ran out, or was ended elsewhere. Whose
 * alerts they were is not known to be here any more. Signing in again brings them back. Never fails.
 */
export async function endAlertsOfNobody(): Promise<void> {
  await alone(endSubscription).catch(() => undefined)
}
