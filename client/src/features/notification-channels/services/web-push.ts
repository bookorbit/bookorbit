import { MonitorSmartphone, Smartphone } from '@lucide/vue'
import type { ChannelErrorCode } from '@bookorbit/types'

import { restingState } from '../lib/channel-status'
import type { ChannelServiceRules } from './channel-service'

const WORDS = 'notificationChannels.services.web_push'

/** Alerts in a browser. The browser says itself where they go, so the form has nothing to fill in. */
export const webPushService: ChannelServiceRules = {
  icon: MonitorSmartphone,
  iconOf: ({ web_push }) => (web_push?.mobile ? Smartphone : MonitorSmartphone),
  color: 'var(--pill-source-purple)',
  group: 'phoneAndChat',
  setUpInBrowser: true,
  withoutCover: true,
  withoutLink: true,

  draft: () => ({}),
  input: () => ({}),
  check: () => ({}),
  refused: {},
  arrivedHint: `${WORDS}.arrivedHint`,

  place: () => [],
  placeWords(channel) {
    const { web_push: device } = channel
    if (device?.installed) return `${WORDS}.place.${device.mobile ? 'homeScreen' : device.thisDevice ? 'hereInstalled' : 'installed'}`
    // One that has no sign-in any more may have been this browser.
    if (restingState(channel)) return `${WORDS}.place.unknown`
    return `${WORDS}.place.${device?.thisDevice ? 'here' : 'elsewhere'}`
  },
  resumesThere,
  pausedHint: (reason) => `${WORDS}.${resumesThere(reason) ? 'resumesHint' : 'testHint'}`,
}

/** What that browser puts right itself, the next time BookOrbit starts in it. */
const ENDED_THERE: ReadonlySet<ChannelErrorCode | null> = new Set<ChannelErrorCode>(['signed_out', 'gone', 'secret_unreadable', 'no_https'])
function resumesThere(reason: ChannelErrorCode | null): boolean {
  return ENDED_THERE.has(reason)
}
