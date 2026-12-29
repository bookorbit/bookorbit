import { computed, onMounted, ref, watch, type Ref } from 'vue'
import { useEventListener } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import type { PersonalChannel, PersonalChannelList } from '@bookorbit/types'

import { useAuth } from '@/features/auth/composables/useAuth'
import { errorMessage } from '@/lib/api-json'
import { DeviceRefusal, dropAlerts, turnOnAlerts } from '../lib/device-alerts'
import { isCheckingDevice } from '../lib/device-check'
import { deviceSupport, type DeviceSupport } from '../lib/device-support'
import { findSubscription } from '../lib/device-subscription'
import { presetChoices, presetEvents, type ChannelEventScope } from '../lib/channel-events'

/** `noAddress`: the server has no https address, which every browser asks for. */
export type DeviceAlertState = DeviceSupport | 'noAddress' | 'asking' | 'turningOn'

/** What came of the last try to turn it on. */
export interface DeviceProblem {
  tone: 'warn' | 'err'
  text: string
}

/** The card "Alerts on this device": whether it can be turned on here, and turning it on. */
export function useDeviceAlerts(list: Ref<PersonalChannelList | null>, scope: Ref<ChannelEventScope>, refreshList: () => Promise<unknown>) {
  const { t } = useI18n({ useScope: 'global' })
  const { user } = useAuth()

  const support = ref(deviceSupport())
  /** Null until the browser has said it. */
  const isSubscribed = ref<boolean | null>(null)
  /** The browser is being checked, or the list is from before that. */
  const isUnsettled = ref(isCheckingDevice.value)
  const busy = ref<'asking' | 'turningOn' | null>(null)
  const problem = ref<DeviceProblem | null>(null)

  const state = computed<DeviceAlertState>(() => {
    if (busy.value) return busy.value
    if (support.value !== 'insecure' && list.value?.deviceAlerts === false) return 'noAddress'
    return support.value
  })
  /** Not when the browser has stopped it meanwhile, although the server does not know that yet. */
  const isOn = computed(
    () =>
      isUnsettled.value ||
      ((list.value?.channels.some((channel) => channel.web_push?.thisDevice) ?? false) &&
        support.value !== 'blocked' &&
        isSubscribed.value !== false),
  )

  /** Permission is given and taken away in the settings of the browser, beside this page. */
  async function look(): Promise<void> {
    support.value = deviceSupport()
    isSubscribed.value = await findSubscription().then(
      (subscription) => subscription !== null,
      () => null,
    )
  }
  onMounted(look)
  useEventListener(window, 'focus', look)
  watch(isCheckingDevice, async (isChecking) => {
    if (!isChecking) await Promise.all([look(), refreshList()])
    isUnsettled.value = isCheckingDevice.value
  })

  /** The channel, or null with a `problem` or a new `state` to read. */
  async function turnOn(): Promise<PersonalChannel | null> {
    if (busy.value || !user.value) return null
    const [preset = 'problems'] = presetChoices(scope.value)
    problem.value = null
    busy.value = Notification.permission === 'granted' ? 'turningOn' : 'asking'
    try {
      return await turnOnAlerts(user.value.id, presetEvents(preset, scope.value), () => (busy.value = 'turningOn'))
    } catch (reason) {
      problem.value = problemOf(reason)
      return null
    } finally {
      await look()
      busy.value = null
    }
  }

  function problemOf(reason: unknown): DeviceProblem | null {
    if (!(reason instanceof DeviceRefusal)) return { tone: 'err', text: errorMessage(reason, 'notificationChannels.services.web_push.failed') }
    // The card itself says what to do about it.
    if (reason.reason === 'blocked') return null
    return { tone: reason.reason === 'dismissed' ? 'warn' : 'err', text: t(`notificationChannels.services.web_push.${reason.reason}`) }
  }

  /** The channel of this browser was deleted. */
  async function forget(): Promise<void> {
    if (user.value) await dropAlerts(user.value.id).catch(() => undefined)
    await look()
  }

  return { state, isOn, problem, turnOn, forget }
}
