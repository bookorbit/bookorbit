<script setup lang="ts">
import type { BrowseHeaderFact } from './browse-header'

/** The dot-separated facts beside a browse header's title. The count never shrinks to make room. */
defineProps<{ facts: BrowseHeaderFact[] }>()
</script>

<template>
  <template v-for="(fact, index) in facts" :key="fact.key">
    <span
      v-if="index > 0"
      class="size-[3px] shrink-0 rounded-full bg-muted-foreground"
      :class="fact.hideOnPhone ? 'hidden md:block' : ''"
      aria-hidden="true"
    />
    <span v-if="fact.icon" class="inline-flex min-w-0 items-center gap-1.5 truncate">
      <component :is="fact.icon" :size="13" class="shrink-0" aria-hidden="true" />
      {{ fact.text }}
    </span>
    <span v-else class="truncate" :class="[fact.key === 'count' ? 'shrink-0' : '', fact.hideOnPhone ? 'hidden md:block' : '']">{{ fact.text }}</span>
  </template>
</template>
