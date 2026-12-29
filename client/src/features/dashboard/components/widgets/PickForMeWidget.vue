<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { Dices } from '@lucide/vue'

import { formatNumber } from '@/i18n/formatters'
import { creditText } from '@/features/series/lib/series-place-label'
import { formatSpan } from '@/features/statistics/shared/lib/format'
import { fetchPickForMe } from '../../api/dashboard-widget.api'
import { useWidgetData } from '../../composables/useWidgetData'
import { bookLocation, readLocation } from '../../lib/book-links'
import { WIDGET_ACTION, WIDGET_BOOK_TITLE, WIDGET_MAIN_ACTION } from '../../lib/widget-actions'
import WidgetCard from '../WidgetCard.vue'
import WidgetCover from '../WidgetCover.vue'

const { t } = useI18n()
const { data, loading, error, refresh } = useWidgetData(fetchPickForMe)

const at = ref(0)
const books = computed(() => data.value?.books ?? [])
const book = computed(() => books.value[at.value % Math.max(1, books.value.length)] ?? null)
const title = computed(() => book.value?.title ?? t('dashboard.common.untitled'))
const position = computed(() =>
  books.value.length > 1
    ? t('dashboard.common.position', {
        current: formatNumber((at.value % books.value.length) + 1),
        total: formatNumber(books.value.length),
      })
    : '',
)

const reason = computed(() => {
  const picked = book.value
  if (!picked) return ''
  switch (picked.reason) {
    case 'rated':
      return t('dashboard.widgets.pickForMe.reasons.rated', { rating: formatNumber(picked.rating ?? 0) })
    case 'short':
      return t('dashboard.widgets.pickForMe.reasons.short')
    case 'next-in-series':
      return t('dashboard.widgets.pickForMe.reasons.nextInSeries', { series: picked.seriesName ?? '' })
    case 'want-to-read':
      return t('dashboard.widgets.pickForMe.reasons.wantToRead')
    default:
      return t('dashboard.widgets.pickForMe.reasons.longestWait', { count: picked.waitingDays }, picked.waitingDays)
  }
})
const length = computed(() => {
  const { pageCount, secondsTotal } = book.value ?? {}
  const time = secondsTotal ? formatSpan(Math.round(secondsTotal / 3600) * 3600 || secondsTotal) : null
  if (pageCount && time) return t('dashboard.widgets.pickForMe.pagesAndTime', { count: pageCount, time }, pageCount)
  if (pageCount) return t('dashboard.widgets.pickForMe.pages', { count: pageCount }, pageCount)
  return time ? t('dashboard.widgets.pickForMe.time', { time }) : ''
})

function handleAgain() {
  at.value += 1
}
</script>

<template>
  <WidgetCard
    type="pick-for-me"
    :title="t('dashboard.widgets.pickForMe.title')"
    :loading="loading && !data"
    :error="error && !data"
    :empty="book ? null : t('dashboard.widgets.pickForMe.empty')"
    :glow="book"
    @retry="refresh"
  >
    <template #side>{{ position }}</template>

    <div v-if="book" class="flex min-h-0 flex-1 gap-4">
      <RouterLink
        :to="bookLocation(book.bookId)"
        :aria-label="title"
        class="h-39 w-26 shrink-0 rounded-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      >
        <WidgetCover :key="book.bookId" :book="book" class="h-39 w-26 rounded-md" />
      </RouterLink>
      <div class="flex min-w-0 flex-1 flex-col">
        <!-- A line that does not fit above the buttons wraps into a second column, out of sight. -->
        <div class="flex min-h-0 flex-1 flex-col flex-wrap overflow-hidden *:w-full" aria-live="polite">
          <h3 :class="WIDGET_BOOK_TITLE">
            <RouterLink :to="bookLocation(book.bookId)" class="hover:underline focus-visible:underline focus-visible:outline-none">{{
              title
            }}</RouterLink>
          </h3>
          <p v-if="creditText(t, book)" class="truncate text-[13px] leading-[1.4] text-muted-foreground">{{ creditText(t, book) }}</p>
          <p class="mt-1.5 line-clamp-2 text-[13px] leading-[1.35] font-[550] text-foreground">{{ reason }}</p>
          <p v-if="length" class="mt-0.5 truncate text-[13px] leading-[1.4] text-muted-foreground">{{ length }}</p>
        </div>
        <div class="mt-2 flex shrink-0 gap-2">
          <RouterLink :to="readLocation(book)" :class="WIDGET_MAIN_ACTION">{{ t('dashboard.widgets.pickForMe.start') }}</RouterLink>
          <button
            v-if="books.length > 1"
            type="button"
            :aria-label="t('dashboard.widgets.pickForMe.again')"
            :class="[WIDGET_ACTION, '@max-[290px]:px-2.5']"
            @click="handleAgain"
          >
            <Dices :size="14" aria-hidden="true" />
            <span class="@max-[290px]:hidden">{{ t('dashboard.widgets.pickForMe.again') }}</span>
          </button>
        </div>
      </div>
    </div>
  </WidgetCard>
</template>
