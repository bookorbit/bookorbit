<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import type { YourSeriesSlot } from '@bookorbit/types'

import { formatNumber } from '@/i18n/formatters'
import { bookLocation } from '../lib/book-links'
import WidgetBar from './WidgetBar.vue'
import WidgetCover from './WidgetCover.vue'

/** One place in a series: the book that fills it, or the number of the one that is missing. */
const props = defineProps<{ slotEntry: YourSeriesSlot; current?: boolean }>()

const { t } = useI18n()
const indexText = computed(() => {
  const index = Number(props.slotEntry.seriesIndex ?? Number.NaN)
  return Number.isNaN(index) ? '' : formatNumber(index)
})
</script>

<template>
  <li class="aspect-[2/3] min-w-0">
    <RouterLink
      v-if="slotEntry.book"
      :to="bookLocation(slotEntry.book.bookId)"
      :title="slotEntry.book.title ?? undefined"
      :aria-label="slotEntry.book.title ?? t('dashboard.common.untitled')"
      :aria-current="current ? 'true' : undefined"
      class="relative block size-full rounded-[3px] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      <WidgetCover :book="slotEntry.book" mini class="size-full rounded-[3px]" />
      <WidgetBar :progress="slotEntry.book.progress" on-cover class="absolute inset-x-1 bottom-1 h-0.75" />
      <!-- Inside the cover, so it touches neither its neighbours nor the line above. -->
      <span v-if="current" class="absolute inset-0 rounded-[3px] border-2 border-primary" aria-hidden="true" />
    </RouterLink>
    <span
      v-else
      class="grid size-full place-items-center rounded-[3px] border border-dashed border-muted-foreground text-[11.5px] font-semibold tabular-nums text-muted-foreground"
      :title="t('dashboard.widgets.yourSeries.slotMissing', { index: indexText })"
      >{{ indexText }}</span
    >
  </li>
</template>
