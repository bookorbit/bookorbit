<script setup lang="ts">
import { computed, type Component } from 'vue'
import { useI18n } from 'vue-i18n'
import { BellOff, Check, CircleDashed, Clock, LoaderCircle, LogOut, Pause, RotateCcw, X } from '@lucide/vue'

import { formatDate, formatUpcomingTime } from '@/i18n/formatters'
import type { ChannelPillState } from '../lib/channel-status'

const props = defineProps<{
  state: ChannelPillState
  /** When it goes out, or is tried again. */
  nextAttemptAt?: string | null
  /** Leaves the time out where there is no room for it. */
  short?: boolean
}>()

const { t } = useI18n()

const WARN = 'border-[var(--pill-warning)]/32 bg-[var(--pill-warning)]/12 text-[var(--pill-warning)]'
const ERR = 'border-destructive/32 bg-destructive/12 text-destructive'
const OFF = 'border-border bg-muted text-muted-foreground'

const LOOKS: Record<ChannelPillState, { tone: string; icon?: Component }> = {
  delivered: { tone: 'border-success/30 bg-success/12 text-success', icon: Check },
  sending: { tone: 'border-primary/35 bg-primary/13 text-primary', icon: LoaderCircle },
  // Waiting its turn, or for others of its kind, is nothing to worry about; waiting for another try is.
  held: { tone: OFF, icon: Clock },
  waiting: { tone: OFF, icon: Clock },
  retrying: { tone: WARN, icon: RotateCcw },
  failed: { tone: ERR, icon: X },
  dropped: { tone: OFF, icon: X },
  paused: { tone: ERR, icon: Pause },
  signedOut: { tone: OFF, icon: LogOut },
  noAlerts: { tone: OFF, icon: BellOff },
  unconfirmed: { tone: WARN, icon: CircleDashed },
  unused: { tone: OFF },
}

const look = computed(() => LOOKS[props.state])
const label = computed(() => {
  const { state, nextAttemptAt, short } = props
  if (state !== 'retrying' && state !== 'held') return t(`notificationChannels.status.${state}`)
  if (short || !nextAttemptAt) return t('notificationChannels.status.waiting')
  const at = new Date(nextAttemptAt)
  // It is held for three hours at most, so the time says enough.
  if (state === 'held') return t('notificationChannels.status.held', { time: formatDate(at, { hour: 'numeric', minute: '2-digit' }) })
  return t('notificationChannels.status.retrying', { time: formatUpcomingTime(at) })
})
</script>

<template>
  <span
    class="inline-flex h-[22px] max-w-full shrink-0 items-center gap-[5px] rounded-full border px-2 text-[11.5px] font-[550] whitespace-nowrap"
    :class="look.tone"
  >
    <component
      :is="look.icon"
      v-if="look.icon"
      :size="12"
      :stroke-width="2.5"
      class="shrink-0"
      :class="state === 'sending' ? 'animate-spin motion-reduce:animate-none' : ''"
      aria-hidden="true"
    />
    <span class="truncate">{{ label }}</span>
  </span>
</template>
