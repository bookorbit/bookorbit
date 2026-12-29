import { computed, ref, type Ref } from 'vue'
import type { ChannelTestResult } from '@bookorbit/types'

import { createRequestGeneration } from '@/lib/async'
import { errorMessage } from '@/lib/api-json'
import type { AnyChannel, ChannelCalls, ChannelListOf } from '../api/channel-calls'
import { offeredServices } from '../services'

/** The shared channels of this server, or those of one reader, and what a row of the list can do. */
export function useChannelList<C extends AnyChannel, L extends ChannelListOf<C>>(
  api: Pick<ChannelCalls<C, L>, 'list' | 'update' | 'test'>,
  loadFailure: 'notificationChannels.failures.load' | 'notificationChannels.failures.loadMine' = 'notificationChannels.failures.load',
) {
  const list = ref(null) as Ref<L | null>
  const loading = ref(true)
  const error = ref<string | null>(null)
  const switchingIds = ref(new Set<number>())
  const testingIds = ref(new Set<number>())
  const generation = createRequestGeneration()

  const channels = computed<C[]>(() => list.value?.channels ?? [])
  const services = computed(() => offeredServices(list.value?.services ?? []))
  const linkBase = computed(() => list.value?.linkBase ?? null)
  const maxChannels = computed(() => list.value?.maxChannels ?? 0)
  const paused = computed(() => channels.value.filter((channel) => channel.status === 'paused'))
  const isFull = computed(() => list.value !== null && channels.value.length >= maxChannels.value)

  async function load(): Promise<void> {
    loading.value = true
    try {
      list.value = await api.list()
      error.value = null
    } catch (reason) {
      error.value = errorMessage(reason, loadFailure)
    } finally {
      loading.value = false
    }
  }

  /** Quietly: what is on screen stays when it cannot be read again. */
  async function refresh(): Promise<void> {
    const token = generation.begin()
    const next = await api.list().catch(() => null)
    if (!next || !generation.isCurrent(token)) return
    list.value = next
    error.value = null
  }

  function put(channel: C): void {
    generation.invalidate()
    if (!list.value) return
    const known = list.value.channels.some(({ id }) => id === channel.id)
    list.value = {
      ...list.value,
      channels: known ? list.value.channels.map((item) => (item.id === channel.id ? channel : item)) : [...list.value.channels, channel],
    }
  }

  function drop({ id }: C): void {
    generation.invalidate()
    if (list.value) list.value = { ...list.value, channels: list.value.channels.filter((channel) => channel.id !== id) }
  }

  /** Also starts a paused channel again. */
  async function setOn(channel: C, on: boolean): Promise<C> {
    switchingIds.value.add(channel.id)
    try {
      const changed = await api.update(channel.id, { status: on ? 'active' : 'off' })
      put(changed)
      return changed
    } finally {
      switchingIds.value.delete(channel.id)
    }
  }

  async function test(channel: C): Promise<ChannelTestResult> {
    testingIds.value.add(channel.id)
    try {
      const result = await api.test({
        channelId: channel.id,
        service: channel.service,
        ...('locale' in channel ? { locale: channel.locale } : {}),
      })
      if (result.restarted) await refresh()
      return result
    } finally {
      testingIds.value.delete(channel.id)
    }
  }

  return {
    list,
    channels,
    services,
    linkBase,
    maxChannels,
    paused,
    isFull,
    loading,
    error,
    switchingIds,
    testingIds,
    load,
    refresh,
    put,
    drop,
    setOn,
    test,
  }
}
