<script setup lang="ts">
import { Bell, BellOff, Send, TriangleAlert } from '@lucide/vue'

import type { SendsLine } from '../composables/useChannelWords'

/** One of the two lines that say what a channel sends. */
defineProps<{ line: SendsLine }>()

const TONES: Record<SendsLine['tone'], { icon: typeof Bell; color: string }> = {
  all: { icon: Bell, color: 'text-primary' },
  problems: { icon: TriangleAlert, color: 'text-[var(--pill-warning)]' },
  single: { icon: Send, color: 'text-muted-foreground' },
  none: { icon: BellOff, color: 'text-muted-foreground' },
}
</script>

<template>
  <p class="items-start gap-[7px] text-[13px] leading-[18px]">
    <component :is="TONES[line.tone].icon" :size="13" class="mt-[2.5px] shrink-0" :class="TONES[line.tone].color" aria-hidden="true" />
    <!-- Made to fit, except for the longest words of some languages. A second line would leave the row no room. -->
    <span class="min-w-0 truncate" :title="line.text">{{ line.text }}</span>
  </p>
</template>
