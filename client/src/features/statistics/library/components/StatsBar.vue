<script setup lang="ts">
import { computed } from 'vue'

const props = defineProps<{ value: number; max: number; color: string }>()

const width = computed(() => (props.max > 0 ? `${Math.max(1.5, (props.value / props.max) * 100).toFixed(1)}%` : '0%'))
</script>

<template>
  <span
    class="bg-muted relative block h-2.5 overflow-hidden rounded group-hover:bg-[color-mix(in_oklab,var(--foreground)_10%,var(--muted))]"
    aria-hidden="true"
  >
    <i class="absolute inset-y-0 start-0 rounded" :style="{ width, background: color }" />
  </span>
</template>
