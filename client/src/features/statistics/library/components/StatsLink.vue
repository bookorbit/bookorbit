<script setup lang="ts">
import type { RouteLocationRaw } from 'vue-router'
import { ChevronRight } from '@lucide/vue'

/**
 * A link to the books behind a number. `inline` sits inside a takeaway, in its muted text with a
 * dotted underline; otherwise it is a small foot link with a chevron.
 */
defineProps<{ to: RouteLocationRaw; inline?: boolean }>()
</script>

<template>
  <RouterLink
    v-if="inline"
    :to="to"
    class="text-muted-foreground hover:text-foreground focus-visible:text-foreground focus-visible:outline-ring rounded-sm underline decoration-dotted underline-offset-[3px] focus-visible:outline-2 focus-visible:outline-offset-2"
    ><slot
  /></RouterLink>
  <RouterLink
    v-else
    :to="to"
    class="text-foreground hover:text-primary focus-visible:outline-ring inline-flex items-center gap-[3px] rounded-sm text-xs font-medium no-underline focus-visible:outline-2 focus-visible:outline-offset-2"
  >
    <slot />
    <ChevronRight class="size-3.5 rtl:-scale-x-100" aria-hidden="true" />
  </RouterLink>
</template>
