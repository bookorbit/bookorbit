<script setup lang="ts">
import { ChevronDown, ChevronRight } from '@lucide/vue'

/** "Show top 25" under a list, and "Show fewer" once it is open. */
defineProps<{ label: string; lessLabel: string }>()

const open = defineModel<boolean>({ required: true })

function toggle() {
  open.value = !open.value
}
</script>

<template>
  <div class="mt-2.5 flex justify-end">
    <button
      type="button"
      :aria-expanded="open"
      class="text-foreground hover:text-primary focus-visible:outline-ring inline-flex cursor-pointer items-center gap-[3px] border-0 bg-transparent p-0 text-xs font-medium focus-visible:outline-2 focus-visible:outline-offset-2"
      @click="toggle"
    >
      {{ open ? lessLabel : label }}
      <ChevronDown v-if="open" class="size-3.5" aria-hidden="true" />
      <ChevronRight v-else class="size-3.5 rtl:-scale-x-100" aria-hidden="true" />
    </button>
  </div>
</template>
