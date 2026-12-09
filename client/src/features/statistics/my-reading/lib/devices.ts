import type { ReadingStatsDevice } from '@bookorbit/types'

/**
 * Each device keeps one colour everywhere on the tab: the accent turned by a fixed amount. Sessions
 * added by hand and sessions with no recorded device have no device, so they stay neutral grey.
 */
export const DEVICE_HUES: Record<ReadingStatsDevice, number | null> = {
  kobo: 60,
  koreader: 165,
  web: 215,
  ios: 265,
  android: 315,
  watchos: 100,
  manual: null,
  unknown: null,
}

export const DEVICE_LABEL_KEYS: Record<ReadingStatsDevice, string> = {
  kobo: 'statistics.myReading.devices.kobo',
  koreader: 'statistics.myReading.devices.koreader',
  web: 'statistics.myReading.devices.web',
  ios: 'statistics.myReading.devices.ios',
  android: 'statistics.myReading.devices.android',
  watchos: 'statistics.myReading.devices.watchos',
  manual: 'statistics.myReading.devices.manual',
  unknown: 'statistics.myReading.devices.unknown',
}

/** Shorter names for the day drawer's session lines. */
export const DEVICE_SHORT_LABEL_KEYS: Record<ReadingStatsDevice, string> = {
  ...DEVICE_LABEL_KEYS,
  ios: 'statistics.myReading.devices.iosShort',
  manual: 'statistics.myReading.devices.manualShort',
}

export function isKnownDevice(value: string): value is ReadingStatsDevice {
  return value in DEVICE_HUES
}
