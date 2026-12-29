<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { Check, Ellipsis } from '@lucide/vue'
import type { ChannelDelivery, SharedChannel } from '@bookorbit/types'

import { Button } from '@/components/ui/button'
import { formatDateTime } from '@/i18n/formatters'
import { useChannelWords } from '../composables/useChannelWords'
import { eventIcon } from '../lib/channel-events'
import { canResend, deliveryState } from '../lib/channel-status'
import ChannelLogMenu from './ChannelLogMenu.vue'
import ChannelStatusPill from './ChannelStatusPill.vue'
import ChannelTile from './ChannelTile.vue'

const props = defineProps<{ delivery: ChannelDelivery; channel: SharedChannel | null; busy: boolean }>()
const emit = defineEmits<{ resend: [delivery: ChannelDelivery]; openChannel: [delivery: ChannelDelivery] }>()

const { t } = useI18n()
const { summary, ago, answer, problem } = useChannelWords()

const message = computed(() => summary(props.delivery))
const state = computed(() => deliveryState(props.delivery))
const reason = computed(() => (props.delivery.errorCode === null ? undefined : problem(props.delivery.errorCode, props.channel?.service ?? null)))
/** One mail for each address, so the name of the channel alone would stand there several times. A phone has room for the address only. */
const to = computed(() => [props.channel?.name, props.delivery.recipient].filter(Boolean).join(' · '))
const when = computed(() => ago(props.delivery.createdAt))
const exact = computed(() => formatDateTime(new Date(props.delivery.createdAt)))

// Not `disabled` while it works: a button that is loses the focus.
function handleResend() {
  if (!props.busy) emit('resend', props.delivery)
}
function handleOpenChannel() {
  emit('openChannel', props.delivery)
}
</script>

<template>
  <!-- A phone shows a line of two, and the whole of it opens the menu. Where there is room, it is a line of the table. -->
  <li
    class="relative flex min-h-[70px] items-center gap-3 px-3 py-2 @4xl:col-span-full @4xl:grid @4xl:min-h-[41px] @4xl:grid-cols-subgrid @4xl:gap-x-4 @4xl:px-4 @4xl:py-[3px]"
    :data-testid="`channel-delivery-${delivery.id}`"
  >
    <span v-if="channel" class="contents @4xl:hidden"><ChannelTile :service="channel.service" :size="28" /></span>
    <component :is="eventIcon(delivery.event)" :size="16" class="hidden shrink-0 text-muted-foreground @4xl:block" aria-hidden="true" />

    <div class="min-w-0 flex-1 @4xl:contents">
      <p class="flex min-w-0 items-center gap-2 text-[13.5px] leading-[17px] font-medium text-foreground @4xl:text-sm @4xl:leading-[17px]">
        <span class="line-clamp-2 min-w-0 [overflow-wrap:anywhere]" :title="message.full">{{ message.short }}</span>
        <span
          v-if="delivery.count > 1"
          class="hidden shrink-0 rounded-[5px] bg-foreground/8 px-[5px] text-[11.5px] leading-[17px] font-normal whitespace-nowrap text-muted-foreground @4xl:inline"
        >
          {{ t('notificationChannels.log.inOne', { count: delivery.count }) }}
        </span>
      </p>
      <p class="mt-0.5 flex min-w-0 items-center gap-2 text-xs text-muted-foreground @4xl:mt-0 @4xl:text-[13.5px] @4xl:text-foreground">
        <span v-if="channel" class="hidden @4xl:contents"><ChannelTile :service="channel.service" :size="22" /></span>
        <span v-if="delivery.recipient" class="min-w-0 leading-4" :title="to">
          <span class="hidden truncate @4xl:block"
            ><bdi>{{ channel?.name ?? '' }}</bdi></span
          >
          <span class="block truncate text-xs leading-4 text-muted-foreground"
            ><bdi>{{ delivery.recipient }}</bdi></span
          >
        </span>
        <span v-else class="line-clamp-1 min-w-0 leading-[17px] [overflow-wrap:anywhere] @4xl:line-clamp-2" :title="to"
          ><bdi>{{ channel?.name ?? '' }}</bdi></span
        >
      </p>
    </div>

    <div class="flex shrink-0 flex-col items-end gap-1 @4xl:contents">
      <span class="flex @4xl:hidden">
        <template v-if="state === 'delivered'">
          <Check :size="14" :stroke-width="2.5" class="text-success" aria-hidden="true" />
          <span class="sr-only">{{ t('notificationChannels.status.delivered') }}</span>
        </template>
        <ChannelStatusPill v-else :state="state" short />
      </span>
      <span class="hidden min-w-0 @4xl:flex"><ChannelStatusPill :state="state" :next-attempt-at="delivery.nextAttemptAt" /></span>
      <span
        class="hidden min-w-0 font-mono text-xs leading-4 [overflow-wrap:anywhere] @4xl:block"
        :class="state === 'failed' ? 'text-destructive' : 'text-muted-foreground'"
        :title="reason"
      >
        <bdi>{{ answer(delivery, channel?.service ?? null) }}</bdi>
      </span>
      <span
        class="text-xs whitespace-nowrap text-muted-foreground tabular-nums @4xl:text-[12.5px] @4xl:leading-[17px] @4xl:whitespace-normal"
        :title="exact"
        >{{ when }}</span
      >
    </div>

    <ChannelLogMenu :delivery="delivery" :busy="busy" :channel="channel" @resend="handleResend" @open-channel="handleOpenChannel">
      <button
        type="button"
        class="absolute inset-0 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset @4xl:hidden"
        :aria-label="t('notificationChannels.log.moreActions', { message: message.full })"
      />
    </ChannelLogMenu>
    <div class="hidden items-center justify-end gap-1.5 @4xl:flex">
      <Button
        v-if="canResend(state) && !delivery.outOfSight"
        variant="outline"
        size="sm"
        type="button"
        class="h-6 rounded-[6px] px-2 text-xs aria-disabled:cursor-default aria-disabled:opacity-50"
        :aria-disabled="busy"
        :aria-label="t('notificationChannels.log.resendMessage', { message: message.full })"
        @click="handleResend"
      >
        {{ t('notificationChannels.log.resend') }}
      </Button>
      <ChannelLogMenu :delivery="delivery" :busy="busy" :channel="channel" @resend="handleResend" @open-channel="handleOpenChannel">
        <Button
          variant="ghost"
          size="icon-sm"
          type="button"
          class="size-7"
          :aria-label="t('notificationChannels.log.moreActions', { message: message.full })"
          data-row-menu
        >
          <Ellipsis :size="16" aria-hidden="true" />
        </Button>
      </ChannelLogMenu>
    </div>
  </li>
</template>
