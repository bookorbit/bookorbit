<script setup lang="ts">
import { RouterLink, type RouteLocationRaw } from 'vue-router'

import WidgetBar from './WidgetBar.vue'

/** A book in a card that lists three: its title over the whole width, then how far it is beside what it comes to. */
withDefaults(defineProps<{ to: RouteLocationRaw; title: string; note: string; progress: number; gain?: number; main?: boolean }>(), {
  gain: 0,
  main: false,
})
defineSlots<{ cover: () => unknown; result: () => unknown }>()
</script>

<template>
  <li class="min-w-0">
    <RouterLink
      :to="to"
      :title="title"
      class="group/row flex h-11.5 gap-3 rounded-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      <slot name="cover" />
      <span class="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] grid-rows-[17px_26px] content-between gap-x-3">
        <span
          class="col-span-2 truncate text-[12.5px] leading-[17px] font-semibold tracking-[-0.02em] text-foreground @[320px]:text-[13.5px] @[320px]:tracking-normal group-hover/row:underline"
          >{{ title }}</span
        >
        <span class="grid content-center gap-1.25">
          <WidgetBar :progress="progress" :gain="gain" class="h-1.25" />
          <span class="truncate text-xs leading-3 text-muted-foreground">{{ note }}</span>
        </span>
        <span
          class="grid h-6.5 min-w-17 place-items-center rounded-[7px] px-2 text-[12.5px] font-[650] tabular-nums"
          :class="main ? 'bg-primary text-primary-foreground' : 'bg-muted-foreground/15 text-foreground'"
          ><slot name="result"
        /></span>
      </span>
    </RouterLink>
  </li>
</template>
