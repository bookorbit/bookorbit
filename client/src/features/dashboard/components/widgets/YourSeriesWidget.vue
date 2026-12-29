<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { useElementSize } from '@vueuse/core'
import { Headphones, Play } from '@lucide/vue'
import { isAudioFormat, type YourSeriesEntry, type YourSeriesSlot } from '@bookorbit/types'

import { formatNumber } from '@/i18n/formatters'
import { seriesLocation } from '@/features/series/lib/series-location'
import { fetchYourSeries } from '../../api/dashboard-widget.api'
import { useWidgetData } from '../../composables/useWidgetData'
import { bookLocation, readLocation } from '../../lib/book-links'
import { coverRow, windowAround } from '../../lib/cover-row'
import { WIDGET_ACTION, WIDGET_BOOK_TITLE, WIDGET_MAIN_ACTION } from '../../lib/widget-actions'
import SeriesSlot from '../SeriesSlot.vue'
import WidgetCard from '../WidgetCard.vue'
import WidgetCover from '../WidgetCover.vue'
import WidgetSwitch from '../WidgetSwitch.vue'

const LARGEST_SLOT = 66
const SMALLEST_SLOT = 42
const SLOT_GAP = 6
/** Room for the books in the narrowest card, until the card has been measured. */
const NARROW_ROW = { width: 208, height: 60 }

const { t } = useI18n()
const { data, loading, error, refresh } = useWidgetData(fetchYourSeries)

const at = ref(0)
const series = computed(() => data.value?.series ?? [])
const entry = computed(() => series.value[at.value] ?? series.value[0] ?? null)
const focus = computed(() => Math.max(0, entry.value?.slots.findIndex((slot) => slot.book?.bookId === entry.value?.currentBookId) ?? 0))
const current = computed(() => (entry.value?.currentBookId == null ? null : (entry.value.slots[focus.value]?.book ?? null)))
/** A finished series shows the first book it has. */
const face = computed(
  () => current.value ?? entry.value?.slots.find((slot) => slot.book?.hasCover)?.book ?? entry.value?.slots.find((slot) => slot.book)?.book,
)
const actionIcon = computed(() => (current.value?.fileFormat && isAudioFormat(current.value.fileFormat) ? Headphones : Play))

const rowEl = ref<HTMLElement | null>(null)
const { width: rowWidth, height: rowHeight } = useElementSize(rowEl)
/** The row takes what the name above leaves, so a name of one line makes for larger covers than one of two. */
const row = computed(() =>
  coverRow(entry.value?.slots.length ?? 0, rowWidth.value || NARROW_ROW.width, {
    height: Math.max(SMALLEST_SLOT, Math.min(LARGEST_SLOT, rowHeight.value || NARROW_ROW.height)),
    minHeight: SMALLEST_SLOT,
    gap: SLOT_GAP,
  }),
)
const slots = computed(() => windowAround(entry.value?.slots ?? [], focus.value, row.value.count))

const note = computed(() => (entry.value ? noteOf(entry.value, entry.value.slots[focus.value] ?? null) : ''))
const tally = computed(() => {
  if (!entry.value || entry.value.currentBookId === null) return ''
  const { missingCount, finishedCount, ownedCount } = entry.value
  if (missingCount > 0) return t('dashboard.widgets.yourSeries.missing', { count: missingCount }, missingCount)
  return t('dashboard.widgets.yourSeries.readOf', { read: formatNumber(finishedCount), total: formatNumber(ownedCount) })
})

/** The book being read, else the one to read next, else that all are read. */
function noteOf({ unit, currentBookId, currentStarted, finishedCount }: YourSeriesEntry, slot: YourSeriesSlot | null): string {
  if (currentBookId === null) return t('dashboard.widgets.yourSeries.finished', { count: finishedCount }, finishedCount)
  const position = slot?.seriesIndex ?? null
  if (position === null) return slot?.book?.title ?? ''
  // Kept as written: 5.10 is not 5.1, though they are one number.
  const index = position.includes('.') ? position : formatNumber(Number(position))
  return t(`dashboard.widgets.yourSeries.${currentStarted ? 'reading' : 'next'}.${unit ?? 'book'}`, { index })
}

function slotKey(slot: YourSeriesSlot, place: number): string {
  return slot.book ? `book-${slot.book.bookId}` : `missing-${slot.seriesIndex ?? place}`
}
</script>

<template>
  <WidgetCard
    type="your-series"
    :title="t('dashboard.widgets.yourSeries.title')"
    :loading="loading && !data"
    :error="error && !data"
    :empty="entry ? null : t('dashboard.widgets.yourSeries.empty')"
    :glow="face"
    @retry="refresh"
  >
    <template #side>
      <WidgetSwitch v-model="at" :total="series.length" />
    </template>

    <div v-if="entry && face" class="flex min-h-0 flex-1 gap-4">
      <RouterLink
        :to="bookLocation(face.bookId)"
        :aria-label="face.title ?? t('dashboard.common.untitled')"
        class="h-39 w-26 shrink-0 rounded-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      >
        <WidgetCover :key="face.bookId" :book="face" class="h-39 w-26 rounded-md" />
      </RouterLink>

      <div class="flex min-w-0 flex-1 flex-col">
        <h3 :class="WIDGET_BOOK_TITLE">
          <RouterLink :to="seriesLocation(entry.seriesId)" class="hover:underline focus-visible:underline focus-visible:outline-none">{{
            entry.name
          }}</RouterLink>
        </h3>
        <!-- One line high: where the tally does not fit beside the note, it wraps out of sight. -->
        <p class="mt-0.5 flex h-4.5 shrink-0 flex-wrap gap-x-1.5 overflow-hidden text-[13px] leading-4.5 text-muted-foreground">
          <span class="max-w-full truncate">{{ note }}</span>
          <span v-if="tally" class="before:me-1.5 before:content-['·']">{{ tally }}</span>
        </p>

        <ol ref="rowEl" class="mt-2 flex min-h-0 flex-1 items-end" :style="{ gap: `${row.gap}px` }">
          <SeriesSlot
            v-for="(slot, place) in slots"
            :key="slotKey(slot, place)"
            :slot-entry="slot"
            :current="slot.book !== null && slot.book.bookId === entry.currentBookId"
            class="shrink-0"
            :style="{ width: `${row.width}px` }"
          />
        </ol>

        <div class="mt-2.5 flex shrink-0">
          <RouterLink v-if="current" :to="readLocation(current)" :class="[WIDGET_MAIN_ACTION, 'max-sm:flex-1']">
            <component :is="actionIcon" :size="14" :class="{ 'fill-current': actionIcon === Play }" aria-hidden="true" />
            {{ entry.currentStarted ? t('dashboard.widgets.yourSeries.continue') : t('dashboard.widgets.yourSeries.start') }}
          </RouterLink>
          <RouterLink v-else :to="seriesLocation(entry.seriesId)" :class="[WIDGET_ACTION, 'max-sm:flex-1']">
            {{ t('dashboard.widgets.yourSeries.open') }}
          </RouterLink>
        </div>
      </div>
    </div>
  </WidgetCard>
</template>
