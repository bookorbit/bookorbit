<script setup lang="ts">
import type { Component } from 'vue'

defineProps<{
  label: string
  tone: string
  icon?: Component | null
  /** Only the icon, where several pills share too little room: always, or in a table that is small. */
  short?: boolean | 'small-table'
}>()
</script>

<template>
  <span
    class="inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-semibold whitespace-nowrap"
    :class="tone"
    :title="short ? label : undefined"
  >
    <component :is="icon" v-if="icon" :size="11" class="shrink-0" aria-hidden="true" />
    <span :class="short === 'small-table' ? '@max-[860px]:sr-only' : short ? 'sr-only' : ''">{{ label }}</span>
  </span>
</template>
