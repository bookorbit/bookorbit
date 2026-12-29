<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { BellOff, Check, Pencil } from '@lucide/vue'
import type { PersonalChannel } from '@bookorbit/types'

import { Button } from '@/components/ui/button'
import ToggleSwitch from '@/components/ui/ToggleSwitch.vue'
import { formatDateTime } from '@/i18n/formatters'
import { useChannelWords } from '../composables/useChannelWords'
import type { ChannelEventScope } from '../lib/channel-events'
import { channelState, isOn, restingState, type ChannelPillState } from '../lib/channel-status'
import ChannelSendsLine from './ChannelSendsLine.vue'
import ChannelStatusPill from './ChannelStatusPill.vue'
import ChannelTile from './ChannelTile.vue'

const props = defineProps<{
  channel: PersonalChannel
  scope: ChannelEventScope
  switching: boolean
  /** This browser shows no alerts, whatever the server thinks. */
  stoppedHere: boolean
}>()
const emit = defineEmits<{ edit: [channel: PersonalChannel]; confirm: [channel: PersonalChannel]; switch: [channel: PersonalChannel, on: boolean] }>()

const { t } = useI18n()
const { sendsLines, when, whereabouts } = useChannelWords()

/** On a wide page there is only room for what a reader has to know. */
const TROUBLE: readonly ChannelPillState[] = ['paused', 'signedOut', 'noAlerts', 'unconfirmed', 'retrying', 'failed']

const state = computed(() => channelState(props.channel))
const isTrouble = computed(() => TROUBLE.includes(state.value))
const lines = computed(() => sendsLines(props.channel, props.scope))
const where = computed(() => whereabouts(props.channel))
const exact = computed(() => {
  const at = props.channel.status === 'paused' ? props.channel.pausedAt : (props.channel.lastDelivery?.createdAt ?? props.channel.createdAt)
  return at ? formatDateTime(new Date(at)) : undefined
})
/** The shared channel it goes through was closed or deleted, so it can neither be started nor confirmed. */
const isBaseGone = computed(() => props.channel.usesShared && props.channel.sharedChannel === null)
/** Alerts to a browser that rest start there, and not here. */
const isStuck = computed(() => (isBaseGone.value && !isOn(props.channel)) || restingState(props.channel) !== null)
const canConfirm = computed(() => state.value === 'unconfirmed' && !isBaseGone.value)

// Not `disabled`: a button that is loses the focus.
function handleSwitch(on: boolean) {
  if (!props.switching && !isStuck.value) emit('switch', props.channel, on)
}
function handleEdit() {
  emit('edit', props.channel)
}
function handleConfirm() {
  emit('confirm', props.channel)
}
</script>

<template>
  <!-- One row in two shapes: a card on a phone, and a line in the columns of the list where the page is wide enough. -->
  <li
    class="relative flex min-h-[116px] items-start gap-3 px-3.5 py-3 @xl:col-span-full @xl:grid @xl:min-h-[68px] @xl:grid-cols-subgrid @xl:items-center @xl:gap-0 @xl:px-4 @xl:py-1"
    :class="state === 'paused' ? 'bg-destructive/[0.05]' : ''"
    :data-testid="`channel-row-${channel.id}`"
  >
    <ChannelTile :service="channel.service" :view="channel" class="@xl:me-3.5" />

    <div class="min-w-0 flex-1 @xl:contents">
      <div class="min-w-0 @xl:me-4">
        <div class="flex flex-wrap items-center gap-x-2 gap-y-1 pe-12 @xl:pe-0">
          <p class="min-w-0 text-sm leading-5 font-medium text-foreground [overflow-wrap:anywhere]">{{ channel.name }}</p>
          <span
            v-if="channel.web_push?.thisDevice"
            class="inline-flex h-[22px] shrink-0 items-center gap-[5px] rounded-full border px-2 text-[11.5px] font-[550] whitespace-nowrap"
            :class="
              stoppedHere
                ? 'border-[var(--pill-warning)]/32 bg-[var(--pill-warning)]/12 text-[var(--pill-warning)]'
                : 'border-primary/35 bg-primary/13 text-primary'
            "
          >
            <component :is="stoppedHere ? BellOff : Check" :size="12" :stroke-width="2.5" class="shrink-0" aria-hidden="true" />
            {{ t(`notificationChannels.services.web_push.${stoppedHere ? 'stoppedHere' : 'thisDevice'}`) }}
          </span>
          <span v-if="isTrouble" class="hidden max-w-full @xl:flex" :title="when(channel)">
            <ChannelStatusPill :state="state" :next-attempt-at="channel.nextAttemptAt" />
          </span>
        </div>
        <p class="line-clamp-2 min-w-0 text-xs leading-[1.45] [overflow-wrap:anywhere] text-muted-foreground @xl:mt-[3px]" :title="where.join(' · ')">
          {{ where[0] }}
          <!-- A phone only has room for the last part. -->
          <span v-for="(part, index) in where.slice(1)" :key="index" :class="index < where.length - 2 ? 'hidden @xl:inline' : ''">
            <span aria-hidden="true" class="mx-0.5">{{ ' · ' }}</span>
            <bdi>{{ part }}</bdi>
          </span>
        </p>
      </div>

      <div class="mt-1 min-w-0 @xl:me-3.5 @xl:mt-0">
        <ChannelSendsLine
          v-for="(line, index) in lines"
          :key="index"
          :line="line"
          :class="index === 0 ? 'flex text-foreground' : 'mt-1 hidden text-muted-foreground @xl:flex'"
        />
      </div>

      <div class="absolute end-3.5 top-3 flex @xl:static @xl:me-2.5">
        <ToggleSwitch
          class="aria-disabled:cursor-default aria-disabled:opacity-50"
          :model-value="isOn(channel)"
          :aria-disabled="switching || isStuck"
          :aria-label="t('notificationChannels.list.switch', { name: channel.name })"
          @update:model-value="handleSwitch"
        />
      </div>

      <div class="mt-1.5 flex min-w-0 flex-wrap items-center gap-x-2 pe-10 @xl:contents" :class="canConfirm ? 'gap-y-2.5' : 'gap-y-1'">
        <ChannelStatusPill :state="state" short class="@xl:hidden" />
        <Button
          v-if="canConfirm"
          variant="outline"
          size="sm"
          type="button"
          class="-my-1 ms-auto -me-2.5 h-7 rounded-[7px] px-[9px] text-[13px] @xl:m-0 @xl:me-1.5"
          :aria-label="t('notificationChannels.list.confirmChannel', { name: channel.name })"
          @click="handleConfirm"
        >
          {{ t('notificationChannels.list.confirm') }}
        </Button>
        <!-- What there is to do about it takes the place of when it was added. -->
        <span v-else class="text-xs text-muted-foreground @xl:hidden" :title="exact">{{ when(channel) }}</span>
      </div>
    </div>

    <Button
      variant="outline"
      size="icon-sm"
      type="button"
      class="absolute end-2 bottom-2.5 size-8 border-transparent bg-transparent shadow-none dark:border-transparent dark:bg-transparent @xl:static @xl:col-start-6 @xl:size-7 @xl:rounded-[7px] @xl:border-border @xl:bg-background @xl:shadow-xs dark:@xl:border-input dark:@xl:bg-input/30"
      :aria-label="t('notificationChannels.list.editChannel', { name: channel.name })"
      @click="handleEdit"
    >
      <Pencil :size="14" aria-hidden="true" />
    </Button>
  </li>
</template>
