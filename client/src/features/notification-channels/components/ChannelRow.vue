<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { Loader2, Pencil, PlugZap, Users } from '@lucide/vue'
import type { SharedChannel } from '@bookorbit/types'

import { Button } from '@/components/ui/button'
import ToggleSwitch from '@/components/ui/ToggleSwitch.vue'
import { formatDateTime } from '@/i18n/formatters'
import { useChannelWords } from '../composables/useChannelWords'
import { channelState, isOn } from '../lib/channel-status'
import ChannelSendsLine from './ChannelSendsLine.vue'
import ChannelStatusPill from './ChannelStatusPill.vue'
import ChannelTile from './ChannelTile.vue'

const props = defineProps<{ channel: SharedChannel; switching: boolean; testing: boolean }>()
const emit = defineEmits<{ edit: [channel: SharedChannel]; test: [channel: SharedChannel]; switch: [channel: SharedChannel, on: boolean] }>()

const { t } = useI18n()
const { sendsLines, when, serviceName, place: placeOf } = useChannelWords()

const state = computed(() => channelState(props.channel))
const lines = computed(() => sendsLines(props.channel))
const place = computed(() => placeOf(props.channel))
/** When the next message goes out, or is tried. */
const nextAt = computed(() => (state.value === 'held' ? props.channel.lastDelivery?.nextAttemptAt : props.channel.nextAttemptAt))
const exact = computed(() => {
  const at = props.channel.status === 'paused' ? props.channel.pausedAt : (props.channel.lastDelivery?.createdAt ?? props.channel.createdAt)
  return at ? formatDateTime(new Date(at)) : undefined
})

// Not `disabled` while it works: a button that is loses the focus.
function handleSwitch(on: boolean) {
  if (!props.switching) emit('switch', props.channel, on)
}
function handleTest() {
  if (!props.testing) emit('test', props.channel)
}
function handleEdit() {
  emit('edit', props.channel)
}
</script>

<template>
  <!-- One row in two shapes: a card on a phone, and a line of the table where the page is wide enough. -->
  <li
    class="relative flex min-h-[116px] items-start gap-3 px-3.5 py-3 @4xl:col-span-full @4xl:grid @4xl:min-h-[68px] @4xl:grid-cols-subgrid @4xl:gap-x-4 @4xl:items-center @4xl:px-4 @4xl:py-1"
    :class="channel.status === 'paused' ? 'bg-destructive/[0.05]' : ''"
    :data-testid="`channel-row-${channel.id}`"
  >
    <ChannelTile :service="channel.service" />

    <div class="min-w-0 flex-1 @4xl:contents">
      <div class="min-w-0">
        <div class="flex flex-wrap items-center gap-x-2 gap-y-1 pe-12 @4xl:pe-0">
          <p class="min-w-0 text-sm leading-5 font-medium text-foreground [overflow-wrap:anywhere]">{{ channel.name }}</p>
          <span
            v-if="channel.openToReaders"
            class="inline-flex h-5 shrink-0 items-center gap-[5px] rounded-full border border-primary/35 bg-primary/13 px-1.5 text-[11.5px] font-[550] whitespace-nowrap text-primary @4xl:h-[22px] @4xl:px-2"
            :title="t('notificationChannels.list.openToReaders')"
          >
            <Users :size="12" :stroke-width="2.5" class="shrink-0" aria-hidden="true" />
            <!-- On a phone it would wrap below the name, and the rows would differ in height. -->
            <span class="sr-only @4xl:not-sr-only">{{ t('notificationChannels.list.openToReaders') }}</span>
          </span>
        </div>
        <p
          class="line-clamp-2 min-w-0 text-xs leading-[1.45] [overflow-wrap:anywhere] text-muted-foreground @4xl:mt-[3px]"
          :title="[serviceName(channel.service), ...place].join(' · ')"
        >
          {{ serviceName(channel.service) }}
          <template v-if="place.length > 0">
            <span aria-hidden="true" class="mx-0.5">{{ ' · ' }}</span>
            <bdi class="@4xl:hidden" dir="ltr">{{ place[place.length - 1] }}</bdi>
            <bdi class="hidden font-mono text-path-dim @4xl:inline" dir="ltr">{{ place.join(' / ') }}</bdi>
          </template>
        </p>
      </div>

      <div class="mt-1 min-w-0 @4xl:mt-0">
        <ChannelSendsLine
          v-for="(line, index) in lines"
          :key="index"
          :line="line"
          :class="index === 0 ? 'flex text-foreground' : 'mt-1 hidden text-muted-foreground @4xl:flex'"
        />
      </div>

      <div class="mt-1.5 flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 pe-10 @4xl:mt-0 @4xl:flex-col @4xl:items-start @4xl:pe-0">
        <span class="flex @4xl:hidden"><ChannelStatusPill :state="state" short /></span>
        <span class="hidden max-w-full @4xl:flex"><ChannelStatusPill :state="state" :next-attempt-at="nextAt" /></span>
        <span class="text-xs text-muted-foreground @4xl:ps-0.5" :title="exact">{{ when(channel) }}</span>
      </div>
    </div>

    <div
      class="absolute inset-y-3 end-3.5 flex flex-col items-end justify-between @4xl:static @4xl:flex-row @4xl:items-center @4xl:justify-end @4xl:gap-1.5"
    >
      <ToggleSwitch
        class="aria-disabled:cursor-default aria-disabled:opacity-50 @4xl:me-2.5"
        :model-value="isOn(channel)"
        :aria-disabled="switching"
        :aria-label="t('notificationChannels.list.switch', { name: channel.name })"
        @update:model-value="handleSwitch"
      />
      <Button
        variant="outline"
        size="sm"
        type="button"
        class="hidden h-7 gap-[5px] rounded-[7px] px-[9px] text-[13px] has-[>svg]:px-[9px] aria-disabled:cursor-default aria-disabled:opacity-50 @4xl:inline-flex"
        :aria-disabled="testing"
        :aria-label="t('notificationChannels.list.testChannel', { name: channel.name })"
        @click="handleTest"
      >
        <Loader2 v-if="testing" :size="14" class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
        <PlugZap v-else :size="14" aria-hidden="true" />
        {{ t('notificationChannels.list.test') }}
      </Button>
      <Button
        variant="outline"
        size="icon-sm"
        type="button"
        class="-me-1.5 -mb-0.5 size-8 border-transparent bg-transparent shadow-none dark:border-transparent dark:bg-transparent @4xl:m-0 @4xl:size-7 @4xl:rounded-[7px] @4xl:border-border @4xl:bg-background @4xl:shadow-xs dark:@4xl:border-input dark:@4xl:bg-input/30"
        :aria-label="t('notificationChannels.list.editChannel', { name: channel.name })"
        @click="handleEdit"
      >
        <Pencil :size="14" aria-hidden="true" />
      </Button>
    </div>
  </li>
</template>
