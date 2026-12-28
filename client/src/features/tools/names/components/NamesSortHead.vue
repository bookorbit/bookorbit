<script setup lang="ts">
import { computed } from 'vue'
import { ArrowDown, ArrowUp, ChevronsUpDown } from '@lucide/vue'
import type { SortOrder } from '../lib/address'

const props = defineProps<{ label: string; sorted: SortOrder | null }>()

const icon = computed(() => (props.sorted === 'desc' ? ArrowDown : props.sorted === 'asc' ? ArrowUp : ChevronsUpDown))
</script>

<template>
  <button
    type="button"
    class="inline-flex items-center gap-1.5 rounded-xs text-xs font-semibold tracking-wider uppercase hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    :class="sorted ? 'text-foreground' : 'text-muted-foreground'"
  >
    {{ label }}
    <component :is="icon" :size="12" class="shrink-0" :class="sorted ? 'text-primary' : 'text-muted-foreground'" aria-hidden="true" />
  </button>
</template>
