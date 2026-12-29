<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { Pause, TriangleAlert } from '@lucide/vue'
import type { SharedChannel } from '@bookorbit/types'

import { Button } from '@/components/ui/button'
import { formatNumber } from '@/i18n/formatters'
import { useChannelWords } from '../composables/useChannelWords'
import { pausedAfterADay } from '../lib/channel-status'

/** Channels that stopped, each with why and the one way out. */
defineProps<{ channels: readonly SharedChannel[] }>()
const emit = defineEmits<{ fix: [channel: SharedChannel] }>()

const { t } = useI18n()
const { problem, pauseAnswer } = useChannelWords()

/** Bound through a call so the locale scanner does not read it as a literal key. */
function sentenceOf(channel: SharedChannel): string {
  return pausedAfterADay(channel) ? 'notificationChannels.attention.pausedAfterDay' : 'notificationChannels.attention.paused'
}
function detailOf(channel: SharedChannel): string {
  const why = problem(channel.pauseReason, channel.service)
  if (channel.undeliveredCount === 0) return why
  return `${why} ${t('notificationChannels.attention.undelivered', { count: channel.undeliveredCount })}`
}
function handleFix(channel: SharedChannel) {
  emit('fix', channel)
}
</script>

<template>
  <section
    aria-labelledby="channel-attention-heading"
    class="@container overflow-hidden rounded-lg border border-[var(--pill-warning)]/35 bg-[color-mix(in_oklch,var(--pill-warning)_6%,var(--card))] shadow-xs"
  >
    <div class="flex items-center gap-3 border-b border-[var(--pill-warning)]/25 px-4 py-2.5">
      <h3 id="channel-attention-heading" class="flex items-center gap-2 text-sm font-semibold whitespace-nowrap text-[var(--pill-warning)]">
        <TriangleAlert :size="15" class="shrink-0" aria-hidden="true" />
        {{ t('notificationChannels.attention.title') }}
      </h3>
      <p class="text-xs text-muted-foreground tabular-nums">
        {{ t('notificationChannels.attention.count', { count: channels.length, shown: formatNumber(channels.length) }) }}
      </p>
    </div>
    <ul class="divide-y divide-[var(--pill-warning)]/15">
      <li
        v-for="channel in channels"
        :key="channel.id"
        class="grid grid-cols-[1.75rem_minmax(0,1fr)] items-center gap-x-3 gap-y-2 px-3 py-2.5 sm:px-4 @2xl:grid-cols-[1.75rem_minmax(0,1fr)_auto]"
      >
        <span class="inline-flex size-7 items-center justify-center rounded-full bg-destructive/13 text-destructive" aria-hidden="true">
          <Pause :size="15" />
        </span>
        <div class="min-w-0">
          <i18n-t :keypath="sentenceOf(channel)" tag="p" class="text-sm text-foreground [overflow-wrap:anywhere]" scope="global">
            <template #name
              ><b class="font-semibold">{{ channel.name }}</b></template
            >
          </i18n-t>
          <p class="mt-px text-xs text-muted-foreground [overflow-wrap:anywhere]">
            <template v-if="pauseAnswer(channel)"
              ><span class="font-mono" dir="ltr">{{ pauseAnswer(channel) }}</span> · </template
            >{{ detailOf(channel) }}
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          type="button"
          class="col-start-2 h-7 justify-self-start rounded-[7px] px-[9px] text-[13px] @2xl:col-start-3"
          :aria-label="t('notificationChannels.attention.fixChannel', { name: channel.name })"
          @click="handleFix(channel)"
        >
          {{ t('notificationChannels.attention.fix') }}
        </Button>
      </li>
    </ul>
  </section>
</template>
