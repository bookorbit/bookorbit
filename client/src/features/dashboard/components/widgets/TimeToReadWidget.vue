<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useLocalStorage } from '@vueuse/core'

import { formatPercent } from '@/i18n/formatters'
import { formatSpan } from '@/features/statistics/shared/lib/format'
import { fetchTimeToRead } from '../../api/dashboard-widget.api'
import { useWidgetData } from '../../composables/useWidgetData'
import { readLocation } from '../../lib/book-links'
import { DEFAULT_SITTING, SITTINGS, sittingRows, type SittingRow } from '../../lib/sitting'
import WidgetCard from '../WidgetCard.vue'
import WidgetCover from '../WidgetCover.vue'
import WidgetRow from '../WidgetRow.vue'

const { t } = useI18n()
const { data, loading, error, refresh } = useWidgetData(fetchTimeToRead)

const stored = useLocalStorage('bookorbit:dashboard:sitting', DEFAULT_SITTING)
const sitting = computed(() => SITTINGS.find((seconds) => seconds === stored.value) ?? DEFAULT_SITTING)
const rows = computed(() => sittingRows(data.value?.books ?? [], sitting.value))

function choose(seconds: number) {
  stored.value = seconds
}

function detailOf(row: SittingRow): string {
  const time = formatSpan(row.seconds)
  return row.finishes ? t('dashboard.widgets.timeToRead.toTheEnd', { time }) : t('dashboard.widgets.timeToRead.leftAfter', { time })
}

function resultOf(row: SittingRow): string {
  return row.finishes ? t('dashboard.widgets.timeToRead.finish') : `+${formatPercent(row.gain / 100)}`
}
</script>

<template>
  <WidgetCard
    type="time-to-read"
    :title="t('dashboard.widgets.timeToRead.title')"
    :loading="loading && !data"
    :error="error && !data"
    :empty="data?.books.length ? null : t('dashboard.widgets.timeToRead.empty')"
    skeleton="rows"
    @retry="refresh"
  >
    <template #side>
      <div
        role="group"
        :aria-label="t('dashboard.widgets.timeToRead.sitting')"
        class="-my-1.25 -me-1.25 flex rounded-[9px] bg-muted-foreground/15 p-0.5"
      >
        <button
          v-for="seconds in SITTINGS"
          :key="seconds"
          type="button"
          :aria-pressed="seconds === sitting"
          class="h-6.5 min-w-7 rounded-[7px] px-0.5 text-xs @[290px]:min-w-8 @[290px]:px-1 @[290px]:text-[12.5px] @[300px]:min-w-9.25 @[300px]:px-1.75 font-semibold focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          :class="seconds === sitting ? 'bg-primary text-primary-foreground' : 'text-foreground hover:bg-muted'"
          @click="choose(seconds)"
        >
          {{ formatSpan(seconds) }}
        </button>
      </div>
    </template>

    <ul class="grid flex-1 grid-rows-[repeat(3,46px)] content-between">
      <WidgetRow
        v-for="row in rows"
        :key="row.book.bookId"
        :to="readLocation(row.book)"
        :title="row.book.title ?? t('dashboard.common.untitled')"
        :note="detailOf(row)"
        :progress="row.book.progress"
        :gain="row.gain"
        :main="row.finishes"
      >
        <template #cover><WidgetCover :book="row.book" mini class="h-11.5 w-7.75 rounded-[3px]" /></template>
        <template #result>{{ resultOf(row) }}</template>
      </WidgetRow>
    </ul>
  </WidgetCard>
</template>
