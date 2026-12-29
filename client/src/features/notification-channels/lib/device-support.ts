/** Whether alerts can be turned on in this browser, and if not, why. */
export type DeviceSupport = 'ready' | 'blocked' | 'insecure' | 'homeScreen' | 'oldSystem' | 'unsupported'

/** Safari on an iPad says that it is a Mac. No Mac has a touch screen. */
export function appleTouchDevice(): 'iphone' | 'ipad' | null {
  const { userAgent, platform, maxTouchPoints } = navigator
  if (/iPhone|iPod/.test(userAgent)) return 'iphone'
  return /iPad/.test(userAgent) || (platform === 'MacIntel' && maxTouchPoints > 1) ? 'ipad' : null
}

/** Opened from the Home Screen or the dock instead of in a tab. */
export function isInstalled(): boolean {
  const { standalone } = navigator as Navigator & { standalone?: boolean }
  return standalone === true || window.matchMedia('(display-mode: standalone)').matches
}

/** A phone or a tablet, which is what the list shows another picture for. */
export function isMobileDevice(): boolean {
  const { userAgentData } = navigator as Navigator & { userAgentData?: { mobile: boolean } }
  return userAgentData?.mobile === true || appleTouchDevice() !== null || /Android|Mobile/.test(navigator.userAgent)
}

export function deviceSupport(): DeviceSupport {
  if (!window.isSecureContext) return 'insecure'
  if (appleTouchDevice() !== null && !isInstalled()) return 'homeScreen'
  // From the Home Screen every iPhone and iPad can do it since iOS 16.4, and no other browser before that.
  if (!('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window)) return appleTouchDevice() ? 'oldSystem' : 'unsupported'
  return Notification.permission === 'denied' ? 'blocked' : 'ready'
}
