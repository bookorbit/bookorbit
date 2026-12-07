<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { ChevronDown, Headphones, LibraryBig } from '@lucide/vue'
import type { FinishedBook, FinishedBooksResponse } from '@bookorbit/types'
import { READING_STATS_ROLLING_PERIOD } from '@bookorbit/types'
import { formatDate } from '@/i18n/formatters'
import StatisticsCard from '../../shared/components/StatisticsCard.vue'
import StatisticsCover from '../../shared/components/StatisticsCover.vue'
import StatisticsEmpty from '../../shared/components/StatisticsEmpty.vue'
import { SECOND_HUE, hueColor } from '../../shared/composables/useStatisticsColors'
import { useHoverTip } from '../../shared/composables/useHoverTip'
import { useMyReadingQuery } from '../composables/useMyReadingQuery'
import { formatShortDay, monthName, monthOf, parseDay } from '../../shared/lib/format'

const SHOWN_MONTHS = 4

const { t } = useI18n()
const { data, loading, error } = useMyReadingQuery<FinishedBooksResponse>('finished-books')
const tip = useHoverTip()
const showAll = ref(false)
const listeningColor = hueColor(SECOND_HUE)

const period = computed(() => data.value?.period ?? null)
const books = computed(() => data.value?.books ?? [])
const spansYears = computed(() => !!period.value && period.value.startDay.slice(0, 4) !== period.value.endDay.slice(0, 4))

const months = computed(() => {
  const groups = new Map<string, Array<{ book: FinishedBook; index: number }>>()
  books.value.forEach((book, index) => {
    const key = book.endedOn.slice(0, 7)
    const list = groups.get(key) ?? []
    list.push({ book, index })
    groups.set(key, list)
  })
  return [...groups.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([key, list]) => ({
      key,
      label: spansYears.value
        ? formatDate(parseDay(`${key}-01`), { timeZone: 'UTC', month: 'long', year: 'numeric' })
        : monthName(monthOf(`${key}-01`)),
      books: list,
    }))
})
const shownMonths = computed(() => (showAll.value ? months.value : months.value.slice(0, SHOWN_MONTHS)))
const biggest = computed(() =>
  months.value.reduce<(typeof months.value)[number] | null>((a, b) => (!a || b.books.length > a.books.length ? b : a), null),
)

const periodVariant = computed(() => {
  const p = period.value
  if (!p || p.key === READING_STATS_ROLLING_PERIOD) return 'rolling'
  return p.endDay >= p.today ? 'current' : 'past'
})

function bookTitle(book: FinishedBook): string {
  return book.title || t('statistics.myReading.untitled')
}

function bookLabel(book: FinishedBook): string {
  const finished = t('statistics.myReading.shelf.finishedOn', { date: formatShortDay(book.endedOn) })
  return `${bookTitle(book)}, ${book.listened ? t('statistics.myReading.shelf.finishedListened', { finished }) : finished}`
}

function bookFromEvent(event: Event): FinishedBook | null {
  const el = (event.target as Element | null)?.closest?.('[data-index]')
  const index = Number(el?.getAttribute('data-index'))
  return Number.isInteger(index) ? (books.value[index] ?? null) : null
}

function handleOver(event: MouseEvent) {
  const book = bookFromEvent(event)
  if (!book) return tip.hide()
  const finished = t('statistics.myReading.shelf.finishedOn', { date: formatShortDay(book.endedOn) })
  tip.show(event, {
    title: bookTitle(book),
    lines: [{ text: book.listened ? t('statistics.myReading.shelf.finishedListened', { finished }) : finished, muted: true }],
  })
}

function handleMove(event: MouseEvent) {
  tip.move(event)
}

function handleLeave() {
  tip.hide()
}

function toggleMonths() {
  showAll.value = !showAll.value
}
</script>

<template>
  <StatisticsCard
    :title="t('statistics.myReading.shelf.title')"
    :icon="LibraryBig"
    :hue="225"
    :loading="loading && !data"
    :error="error && !data"
    :skeleton-height="240"
  >
    <StatisticsEmpty
      v-if="!books.length"
      :icon="LibraryBig"
      :title="t('statistics.myReading.shelf.empty.title')"
      :text="t('statistics.myReading.shelf.empty.text')"
    />
    <template v-else>
      <div class="grid gap-2.5" @mouseover="handleOver" @mousemove="handleMove" @mouseleave="handleLeave">
        <div
          v-for="month in shownMonths"
          :key="month.key"
          class="grid grid-cols-[92px_minmax(0,1fr)] items-start gap-3 max-md:grid-cols-1 max-md:gap-1.5"
        >
          <div class="text-foreground pt-0.5 text-[12.5px] font-semibold">
            {{ month.label }}
            <span class="text-muted-foreground block text-xs font-normal max-md:ms-1.5 max-md:inline">{{
              t('statistics.myReading.shelf.bookCount', { count: month.books.length })
            }}</span>
          </div>
          <ul class="m-0 flex list-none flex-wrap gap-1.5 p-0">
            <li v-for="{ book, index } in month.books" :key="index" :data-index="index" class="relative block">
              <component
                :is="book.bookId ? RouterLink : 'span'"
                :to="book.bookId ? { name: 'book-detail', params: { bookId: book.bookId } } : undefined"
                :aria-label="bookLabel(book)"
                class="group focus-visible:outline-ring block rounded-[3px] focus-visible:outline-2 focus-visible:outline-offset-2"
              >
                <StatisticsCover
                  :book-id="book.bookId"
                  :title="book.title"
                  :has-cover="book.hasCover"
                  :cover-version="book.coverVersion"
                  class="bg-muted h-[51px] w-[34px] rounded-[3px] text-[13px] shadow-[0_0_0_1px_color-mix(in_oklab,var(--foreground)_8%,transparent)] transition-transform duration-[120ms] group-hover:-translate-y-[3px] motion-reduce:transition-none"
                />
              </component>
              <span
                v-if="book.listened"
                class="bg-card absolute -end-[3px] -bottom-[3px] grid size-[15px] place-items-center rounded-full shadow-[0_0_0_1px_var(--border)]"
                :style="{ color: listeningColor }"
                aria-hidden="true"
              >
                <Headphones class="size-[9px]" />
              </span>
            </li>
          </ul>
        </div>
      </div>
      <div
        v-if="months.length > SHOWN_MONTHS"
        class="text-muted-foreground mt-2.5 flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 text-xs"
      >
        <span />
        <button
          type="button"
          class="text-foreground hover:text-primary focus-visible:outline-ring inline-flex cursor-pointer items-center gap-1 border-0 bg-transparent p-0 text-xs font-medium focus-visible:outline-2 focus-visible:outline-offset-2"
          :aria-expanded="showAll"
          @click="toggleMonths"
        >
          {{
            showAll ? t('statistics.myReading.shelf.showFewer') : t('statistics.myReading.shelf.showEarlier', { count: months.length - SHOWN_MONTHS })
          }}
          <ChevronDown class="size-3.5" :class="showAll && 'rotate-180'" aria-hidden="true" />
        </button>
      </div>
    </template>

    <template #insight>
      <template v-if="!books.length || !biggest">{{ t('statistics.myReading.shelf.insight.empty') }}</template>
      <i18n-t v-else :keypath="`statistics.myReading.shelf.insight.${periodVariant}`" tag="span" scope="global">
        <template #books
          ><b>{{ t('statistics.myReading.shelf.bookCount', { count: books.length }) }}</b></template
        >
        <template #year>{{ period?.key }}</template>
        <template #month>{{ biggest.label }}</template>
        <template #count>{{ biggest.books.length }}</template>
      </i18n-t>
    </template>
  </StatisticsCard>
</template>
