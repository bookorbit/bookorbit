<script setup lang="ts">
import { computed } from 'vue'
import { BellRing } from '@lucide/vue'
import type { ChannelDestinationView, ChannelService } from '@bookorbit/types'

import { serviceDefinition } from '../services'

/** The tinted square a channel or a service is known by. */
const props = withDefaults(
  defineProps<{
    service: ChannelService
    /** The channel, where one service has more than one picture. */
    view?: ChannelDestinationView
    size?: 22 | 28 | 36 | 40
    /** Without its color, for one that cannot be used. */
    muted?: boolean
  }>(),
  { size: 36 },
)

const SIZES = {
  22: { box: 'size-[22px] rounded-[6px]', icon: 13 },
  28: { box: 'size-7 rounded-[7px]', icon: 15 },
  36: { box: 'size-9 rounded-[9px]', icon: 18 },
  40: { box: 'size-10 rounded-[10px]', icon: 19 },
} as const

const definition = computed(() => serviceDefinition(props.service))
const style = computed(() => {
  const color = (!props.muted && definition.value?.color) || 'var(--muted-foreground)'
  return { color, backgroundColor: `color-mix(in oklch, ${color} 16%, transparent)` }
})
const icon = computed(() => (props.view && definition.value?.iconOf?.(props.view)) ?? definition.value?.icon ?? BellRing)
</script>

<template>
  <span class="inline-flex shrink-0 items-center justify-center" :class="SIZES[size].box" :style="style" aria-hidden="true">
    <component :is="icon" :size="SIZES[size].icon" />
  </span>
</template>
