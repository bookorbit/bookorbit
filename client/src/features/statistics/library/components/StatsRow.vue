<script setup lang="ts">
import type { RouteLocationRaw } from 'vue-router'
import { ChevronRight } from '@lucide/vue'

/**
 * One row of a card's list: a link to the books or the page behind it. The columns come from the
 * card (a `grid-cols-[...]` class); the last one holds the chevron.
 */
withDefaults(
  defineProps<{
    to: RouteLocationRaw
    /** Read instead of the row's text, when the text alone would not say what opens. */
    label?: string
    /** A legend row drops the chevron column to keep its narrow width for the text. */
    chevron?: boolean
  }>(),
  { label: undefined, chevron: true },
)
</script>

<template>
  <RouterLink
    :to="to"
    :aria-label="label"
    class="group text-foreground hover:bg-muted focus-visible:outline-ring -mx-1.5 grid h-[30px] min-w-0 items-center gap-2.5 rounded-md px-1.5 text-[12.5px] no-underline focus-visible:outline-2 focus-visible:outline-offset-2"
  >
    <slot />
    <ChevronRight
      v-if="chevron"
      class="text-muted-foreground size-3.5 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 rtl:-scale-x-100"
      aria-hidden="true"
    />
  </RouterLink>
</template>
