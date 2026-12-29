<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import type { YourWeekDay } from '@bookorbit/types'

import { formatDate, formatList } from '@/i18n/formatters'
import { formatSpan } from '@/features/statistics/shared/lib/format'
import { fetchYourWeek } from '../../api/dashboard-widget.api'
import { useWidgetData } from '../../composables/useWidgetData'
import WidgetCard from '../WidgetCard.vue'
import WidgetCover from '../WidgetCover.vue'

const { t } = useI18n()
const { data, loading, error, refresh } = useWidgetData(fetchYourWeek)

/** Less than a minute apart reads as the same. */
const comparison = computed(() => {
  if (!data.value || data.value.previousSeconds <= 0) return null
  const difference = data.value.totalSeconds - data.value.previousSeconds
  const key = Math.abs(difference) < 60 ? 'same' : difference > 0 ? 'more' : 'less'
  return {
    /** The whole sentence where the card is wide enough for it. */
    forms: [
      { keypath: `dashboard.widgets.yourWeek.${key}`, class: 'hidden @[350px]:inline' },
      { keypath: `dashboard.widgets.yourWeek.${key}Short`, class: '@[350px]:hidden' },
    ],
    difference: formatSpan(Math.abs(difference)),
  }
})
const total = computed(() => formatSpan(data.value?.totalSeconds ?? 0))

const days = computed(() =>
  (data.value?.days ?? []).map((day, index, all) => {
    const isToday = index === all.length - 1
    const date = new Date(`${day.date}T00:00:00Z`)
    return {
      ...day,
      isToday,
      time: day.seconds > 0 ? formatSpan(day.seconds) : '',
      name: isToday ? t('dashboard.widgets.yourWeek.today') : formatDate(date, { weekday: 'short', timeZone: 'UTC' }),
      label: dayLabel(day, isToday ? t('dashboard.widgets.yourWeek.today') : formatDate(date, { weekday: 'long', timeZone: 'UTC' })),
      /** The most read book lies on top, so it is drawn last. */
      stack: [...day.books].reverse(),
    }
  }),
)

function dayLabel(day: YourWeekDay, name: string): string {
  if (day.seconds <= 0) return t('dashboard.widgets.yourWeek.dayNone', { day: name })
  const time = formatSpan(day.seconds)
  if (day.books.length === 0) return t('dashboard.widgets.yourWeek.dayTime', { day: name, time })
  const titles = formatList(day.books.map((book) => book.title ?? t('dashboard.common.untitled')))
  return t('dashboard.widgets.yourWeek.day', { day: name, time, titles })
}
</script>

<template>
  <WidgetCard
    type="your-week"
    :title="t('dashboard.widgets.yourWeek.title')"
    :loading="loading && !data"
    :error="error && !data"
    skeleton="covers"
    @retry="refresh"
  >
    <template #side>
      <template v-if="comparison">
        <i18n-t v-for="form in comparison.forms" :key="form.keypath" v-bind="form" tag="span" scope="global">
          <template #total
            ><b class="font-[650] text-foreground">{{ total }}</b></template
          >
          <template #difference>{{ comparison.difference }}</template>
        </i18n-t>
      </template>
      <b v-else class="font-[650] text-foreground">{{ total }}</b>
    </template>

    <ol class="grid min-h-0 flex-1 grid-cols-[repeat(7,minmax(0,1fr))] gap-1.5">
      <li v-for="day in days" :key="day.date" class="min-w-0">
        <RouterLink
          :to="{ name: 'reading-history' }"
          :title="day.label"
          :aria-label="day.label"
          class="grid h-full grid-cols-[minmax(0,1fr)] grid-rows-[1fr_13px] justify-items-center gap-1 rounded-sm text-[11.5px] leading-[13px] whitespace-nowrap tabular-nums focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          <!-- The label reads the time out; under this width the times would run into each other. -->
          <span class="grid w-full max-w-11 content-end justify-items-center">
            <span class="mb-1 hidden text-foreground @[290px]:block">{{ day.time }}</span>
            <WidgetCover
              v-for="(book, index) in day.stack"
              :key="book.bookId"
              :book="book"
              mini
              class="aspect-[2/3] w-full rounded-sm"
              :class="index > 0 ? 'mt-[calc(-150%+27px)] shadow-[0_-3px_8px_-1px_rgb(0_0_0/0.6)]' : ''"
            />
            <span v-if="day.stack.length === 0" class="aspect-[2/3] w-full rounded-sm border-[1.5px] border-dashed border-muted-foreground" />
          </span>
          <span :class="day.isToday ? 'font-[650] text-foreground' : 'text-muted-foreground'">{{ day.name }}</span>
        </RouterLink>
      </li>
    </ol>
  </WidgetCard>
</template>
