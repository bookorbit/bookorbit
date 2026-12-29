<script setup lang="ts">
import { computed, type Component } from 'vue'
import { Loader2 } from '@lucide/vue'

const props = withDefaults(
  defineProps<{
    label: string
    variant?: 'primary' | 'outline' | 'danger' | 'danger-solid'
    size?: 'row' | 'md' | 'lg' | 'touch'
    icon?: Component | null
    busy?: boolean
    disabled?: boolean
  }>(),
  { variant: 'outline', size: 'md', icon: null },
)

const VARIANTS = {
  primary: 'bg-primary text-primary-foreground hover:bg-primary/90',
  outline: 'border border-border bg-card text-foreground hover:bg-accent',
  danger: 'border border-destructive/30 text-destructive hover:bg-destructive/10',
  'danger-solid': 'bg-destructive text-destructive-foreground hover:bg-destructive/90',
}
const SIZES = {
  row: 'h-7 gap-[5px] px-2 text-xs',
  md: 'h-8 gap-1.5 px-2.5 text-xs',
  lg: 'h-9 gap-2 px-4 text-sm',
  touch: 'h-11 gap-2 px-4 text-sm',
}

const iconSize = computed(() => (props.size === 'row' ? 13 : 14))
</script>

<template>
  <button
    type="button"
    class="inline-flex shrink-0 items-center justify-center rounded-md font-semibold normal-case tracking-normal whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
    :class="[VARIANTS[variant], SIZES[size]]"
    :disabled="disabled || busy"
    :aria-busy="busy || undefined"
  >
    <Loader2 v-if="busy" :size="iconSize" class="shrink-0 animate-spin motion-reduce:animate-none" aria-hidden="true" />
    <component :is="icon" v-else-if="icon" :size="iconSize" class="shrink-0" aria-hidden="true" />
    {{ label }}
  </button>
</template>
