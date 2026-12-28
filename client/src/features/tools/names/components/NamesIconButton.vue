<script setup lang="ts">
import type { Component } from 'vue'

withDefaults(
  defineProps<{
    icon: Component
    label: string
    /** 28, 32, 36 and 44 px. The last two are for fingers. */
    size?: 'sm' | 'md' | 'lg' | 'touch'
    iconSize?: number
    danger?: boolean
    disabled?: boolean
  }>(),
  { size: 'sm', iconSize: 14 },
)

const SIZES = { sm: 'size-7', md: 'size-8', lg: 'size-9', touch: 'size-11' }
</script>

<template>
  <button
    type="button"
    :aria-label="label"
    :title="label"
    :disabled="disabled"
    class="grid shrink-0 place-items-center rounded-md text-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
    :class="[SIZES[size], danger ? 'hover:bg-destructive/10 hover:text-destructive' : 'hover:bg-surface-4']"
  >
    <component :is="icon" :size="iconSize" class="shrink-0" aria-hidden="true" />
  </button>
</template>
