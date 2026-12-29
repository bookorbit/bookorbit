<script setup lang="ts">
import type { Component } from 'vue'

/** A quiet action inside a form, under the field it belongs to. */
defineProps<{ icon?: Component }>()
</script>

<template>
  <button
    type="button"
    class="inline-flex items-center gap-1.5 self-start rounded-xs text-[13px] font-medium text-primary underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
  >
    <component :is="icon" v-if="icon" :size="14" class="shrink-0" aria-hidden="true" />
    <slot />
  </button>
</template>
