<script setup lang="ts">
import { computed, type Component } from 'vue'
import { ChevronDown } from '@lucide/vue'
import { useTimelineContext } from '../lib/timeline-context'

/** One line that is not a sitting: a milestone, a count that opens, an achievement. */
const props = defineProps<{ icon: Component; tone?: 'primary' | 'warning'; openKey?: string; busy?: boolean }>()
const slots = defineSlots<{ default: () => unknown; end?: () => unknown }>()

const { isOpen, toggle } = useTimelineContext()
const open = computed(() => props.openKey !== undefined && isOpen(props.openKey))
const iconTone = computed(() => (props.tone === 'primary' ? 'text-primary' : props.tone === 'warning' ? 'text-warning' : 'text-muted-foreground'))

function handleToggle() {
  if (props.openKey) toggle(props.openKey)
}
</script>

<template>
  <component
    :is="openKey ? 'button' : 'div'"
    :type="openKey ? 'button' : undefined"
    :aria-expanded="openKey ? open : undefined"
    :aria-busy="busy || undefined"
    class="flex min-h-11 w-full items-center gap-2.5 rounded-lg px-1 py-1 text-start text-[12.5px] @xl:min-h-[34px] @xl:px-2.5 @xl:py-0"
    :class="openKey && 'hover:bg-muted/45 focus-visible:outline-2 focus-visible:outline-ring'"
    v-on="openKey ? { click: handleToggle } : {}"
  >
    <span class="grid w-[38px] shrink-0 justify-items-end @xl:w-[62px]" :class="iconTone"
      ><component :is="icon" class="size-3.5" aria-hidden="true"
    /></span>
    <span class="min-w-0 flex-1 leading-[17px] text-muted-foreground [&_b]:font-semibold [&_b]:text-foreground"><slot /></span>
    <span v-if="slots.end || openKey" class="inline-flex shrink-0 items-center gap-2 text-xs whitespace-nowrap text-muted-foreground tabular-nums">
      <slot name="end" />
      <ChevronDown
        v-if="openKey"
        class="size-3.5 transition-transform motion-reduce:transition-none"
        :class="open && 'rotate-180'"
        aria-hidden="true"
      />
    </span>
  </component>
</template>
