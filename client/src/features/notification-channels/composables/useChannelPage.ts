import { computed, nextTick, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useDocumentVisibility, useIntervalFn, useTimeoutFn, whenever } from '@vueuse/core'
import { toast } from 'vue-sonner'
import type { ChannelRequestError } from '@bookorbit/types'

import { formatNumber } from '@/i18n/formatters'
import { ApiError, errorMessage } from '@/lib/api-json'
import type { AnyChannel, ChannelListOf } from '../api/channel-calls'
import { isGone } from '../lib/is-gone'
import type { useChannelList } from './useChannelList'
import { useChannelWords } from './useChannelWords'

/** While something waits or is being sent, and while nothing does. */
const BUSY_POLL_MS = 10_000
const QUIET_POLL_MS = 30_000
/** A message that was sent again has its answer by then. */
const ANSWER_MS = 2_000

export interface ChannelPageParts<C extends AnyChannel> {
  /** Reads again what else is on the page, when the list is read again. */
  refreshRest?: () => Promise<unknown> | undefined
  /** The channel is gone, whoever deleted it. */
  forgotten?: (channel: C) => void
}

/** What a page with a list of channels does with them: it keeps them fresh, says what came of a click, and takes over what the sheet did. */
export function useChannelPage<C extends AnyChannel, L extends ChannelListOf<C>>(
  list: ReturnType<typeof useChannelList<C, L>>,
  { refreshRest, forgotten }: ChannelPageParts<C> = {},
) {
  const { t } = useI18n({ useScope: 'global' })
  const { problem, answerWords } = useChannelWords()

  /** For what changes on the page without words of its own. */
  const announcement = ref('')

  const visibility = useDocumentVisibility()
  const inView = computed(() => visibility.value === 'visible')
  const isBusy = computed(() => list.channels.value.some((channel) => channel.waitingCount > 0 || channel.lastDelivery?.status === 'sending'))

  async function refreshAll(): Promise<void> {
    await Promise.all([list.refresh(), refreshRest?.()])
  }
  function refreshInView(): void {
    if (inView.value && !list.loading.value) void refreshAll()
  }
  useIntervalFn(refreshInView, () => (isBusy.value ? BUSY_POLL_MS : QUIET_POLL_MS))
  whenever(inView, refreshInView)

  const { start: refreshOnceAnswered } = useTimeoutFn(refreshAll, ANSWER_MS, { immediate: false })
  function refreshSoon(): void {
    void refreshAll()
    refreshOnceAnswered()
  }

  async function announce(text: string): Promise<void> {
    announcement.value = ''
    await nextTick()
    announcement.value = text
  }

  async function handleSwitch(channel: C, on: boolean): Promise<void> {
    try {
      const { status } = await list.setOn(channel, on)
      const key = status === 'unconfirmed' ? 'switchedOnUnconfirmed' : on ? 'switchedOn' : 'switchedOff'
      void announce(t(`notificationChannels.list.${key}`, { name: channel.name }))
      if (on) refreshSoon()
    } catch (reason) {
      if (isGone(reason)) return handleGone(channel)
      toast.error(errorMessage(reason, 'notificationChannels.failures.switch'))
      if (reason instanceof ApiError && reason.errorCode === ('SHARED_CHANNEL_UNAVAILABLE' satisfies ChannelRequestError)) void refreshAll()
    }
  }

  async function handleTest(channel: C): Promise<void> {
    try {
      const result = await list.test(channel)
      const { host } = result
      if (result.ok) {
        const ms = formatNumber(result.durationMs)
        const parts = [host === null ? t('notificationChannels.test.sharedArrived', { ms }) : t('notificationChannels.test.arrived', { host, ms })]
        if (result.restarted) parts.push(t('notificationChannels.test.restarted'))
        toast.success(t('notificationChannels.test.arrivedAt', { name: channel.name }), { description: parts.join(' ') })
        if (result.restarted) refreshSoon()
        return
      }
      const parts: string[] = []
      if (result.status !== null) {
        const answer = answerWords(channel.service, result.status)
        parts.push(
          host === null ? t('notificationChannels.test.sharedAnswered', { answer }) : t('notificationChannels.test.answered', { host, answer }),
        )
      }
      toast.error(t('notificationChannels.test.failedAt', { name: channel.name }), {
        description: [...parts, problem(result.code, channel.service)].join(' '),
      })
    } catch (reason) {
      if (isGone(reason)) handleGone(channel)
      else toast.error(errorMessage(reason, 'notificationChannels.failures.test'))
    }
  }

  function handleSaved(channel: C): void {
    list.put(channel)
    refreshSoon()
  }
  function handleDeleted(channel: C): void {
    list.drop(channel)
    forgotten?.(channel)
    void list.refresh()
  }
  /** It was deleted while it was on screen here: a shared one by somebody else, one's own in another place. */
  function handleGone(channel: C): void {
    const own = 'usesShared' in channel
    toast.error(t(own ? 'notificationChannels.failures.goneOwn' : 'notificationChannels.failures.gone', { name: channel.name }))
    handleDeleted(channel)
  }

  return { announcement, refreshAll, refreshSoon, handleSwitch, handleTest, handleSaved, handleDeleted, handleGone }
}
