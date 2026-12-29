<script setup lang="ts">
import type { ChannelDelivery } from '@bookorbit/types'

import { useChannelWords } from '../composables/useChannelWords'
import { eventIcon } from '../lib/channel-events'
import { deliveryState } from '../lib/channel-status'
import ChannelStatusPill from './ChannelStatusPill.vue'

defineProps<{ messages: readonly ChannelDelivery[] }>()

const { summary, ago } = useChannelWords()
</script>

<template>
  <!-- The rows share their columns, so that the pills stand under each other however long a time is. -->
  <ul
    class="grid grid-cols-[auto_minmax(0,1fr)_auto] gap-x-3 divide-y divide-border overflow-hidden rounded-lg border border-border bg-card shadow-xs sm:grid-cols-[auto_minmax(0,1fr)_auto_auto]"
  >
    <li
      v-for="message in messages"
      :key="message.id"
      class="col-span-full grid min-h-[58px] grid-cols-subgrid items-center px-3.5 py-1 sm:min-h-[43px]"
    >
      <component :is="eventIcon(message.event)" :size="15" class="text-muted-foreground" aria-hidden="true" />
      <div class="min-w-0">
        <p class="line-clamp-2 text-[13.5px] leading-[17px] font-medium [overflow-wrap:anywhere] text-foreground" :title="summary(message).full">
          {{ summary(message).short }}
        </p>
        <p v-if="message.recipient" class="truncate text-xs leading-4 text-muted-foreground" :title="message.recipient">
          <bdi>{{ message.recipient }}</bdi>
        </p>
      </div>
      <div class="flex flex-col items-end gap-1 sm:contents">
        <span class="flex sm:hidden"><ChannelStatusPill :state="deliveryState(message)" short /></span>
        <span class="hidden sm:flex"><ChannelStatusPill :state="deliveryState(message)" :next-attempt-at="message.nextAttemptAt" /></span>
        <span class="text-xs whitespace-nowrap text-muted-foreground sm:text-end">{{ ago(message.createdAt) }}</span>
      </div>
    </li>
  </ul>
</template>
