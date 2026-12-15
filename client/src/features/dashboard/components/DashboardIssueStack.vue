<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import type { BookCard, DashboardIssueStack } from '@bookorbit/types'

import { formatNumber } from '@/i18n/formatters'
import { seriesLocation } from '@/features/series/lib/series-location'
import WidgetCover from './WidgetCover.vue'

const props = defineProps<{ book: BookCard; stack: DashboardIssueStack }>()

const { t } = useI18n()

const cover = computed(() => ({
  bookId: props.book.id,
  title: props.book.title,
  authors: props.book.authors,
  hasCover: props.book.hasCover,
  coverVersion: props.book.coverVersion,
  fileFormat: props.book.files[0]?.format ?? null,
}))
const issues = computed(() => t('dashboard.scroller.newIssues', { count: props.stack.count }, props.stack.count))
</script>

<template>
  <RouterLink
    :to="seriesLocation(stack.seriesId, 'periodical')"
    class="group/stack relative block aspect-[2/3] rounded-sm pe-2 pt-2 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
  >
    <span class="relative block size-full">
      <span
        class="absolute inset-0 translate-x-2 -translate-y-2 scale-[0.97] rounded-sm bg-muted-foreground/35 rtl:-translate-x-2"
        aria-hidden="true"
      />
      <span
        class="absolute inset-0 translate-x-1 -translate-y-1 scale-[0.985] rounded-sm bg-muted-foreground/60 rtl:-translate-x-1"
        aria-hidden="true"
      />
      <WidgetCover :book="cover" class="size-full rounded-sm" />
      <span class="absolute end-2 top-2 rounded-full bg-black/80 px-2 py-0.5 text-xs font-[650] tabular-nums text-white" aria-hidden="true">{{
        formatNumber(stack.count)
      }}</span>
      <span
        class="absolute inset-x-0 bottom-0 grid gap-px rounded-b-sm bg-linear-to-t from-black/90 from-50% to-transparent px-2.5 pt-8.5 pb-2.5 text-white opacity-0 transition-opacity duration-150 group-hover/stack:opacity-100 group-focus-visible/stack:opacity-100 pointer-coarse:opacity-100"
      >
        <span class="line-clamp-2 text-[12.5px] leading-tight font-[650]">{{ stack.name }}</span>
        <span class="text-xs">{{ issues }}</span>
      </span>
    </span>
  </RouterLink>
</template>
