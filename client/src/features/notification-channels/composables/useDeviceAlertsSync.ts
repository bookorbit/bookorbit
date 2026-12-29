import { watch } from 'vue'
import { useEventListener } from '@vueuse/core'
import { Permission } from '@bookorbit/types'

import { useAuth } from '@/features/auth/composables/useAuth'
import { usePermissions } from '@/features/auth/composables/usePermissions'
import router from '@/router'
import { isCheckingDevice } from '../lib/device-check'
import { readDeviceRecord } from '../lib/device-subscription'

/** For as long as BookOrbit is open: alerts follow who is signed in, and a click on one opens its page here. */
export function useDeviceAlertsSync(): void {
  const { user } = useAuth()
  const { hasPermission, isDemoRestrictedAccount } = usePermissions()

  watch(
    () => user.value?.id,
    async (userId) => {
      if (userId === undefined) return
      // Nothing is loaded or asked for readers who never turned alerts on in this browser.
      const { owner, channels } = readDeviceRecord()
      if (channels[userId] === undefined && (owner === null || owner === userId)) return
      isCheckingDevice.value = true
      try {
        const { checkAlerts } = await import('../lib/device-alerts')
        await checkAlerts(userId, hasPermission(Permission.NotificationAccess) && !isDemoRestrictedAccount.value)
      } catch {
        // The next start tries again.
      } finally {
        isCheckingDevice.value = false
      }
    },
    { immediate: true },
  )

  if ('serviceWorker' in navigator) useEventListener(navigator.serviceWorker, 'message', openPage)
}

/** From `push-sw.js`, which opens the page itself when nobody answers. */
function openPage({ data, ports }: MessageEvent<{ type?: unknown; path?: unknown } | null>): void {
  if (data?.type !== 'bookorbit:open' || typeof data.path !== 'string' || !/^\/(?!\/)/.test(data.path)) return
  ports[0]?.postMessage('opened')
  void router.push(data.path)
}
