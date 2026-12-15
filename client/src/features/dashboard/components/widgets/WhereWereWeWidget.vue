<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { Play } from '@lucide/vue'
import type { StoryRecapBeat } from '@bookorbit/types'

import { formatNumber, formatPercent, formatRelativeFromNow } from '@/i18n/formatters'
import { creditText } from '@/features/series/lib/series-place-label'
import { formatSpan } from '@/features/statistics/shared/lib/format'
import { useStoryRecap } from '../../composables/useStoryRecap'
import { bookLocation, readLocation } from '../../lib/book-links'
import { WIDGET_BOOK_TITLE, WIDGET_MAIN_ACTION } from '../../lib/widget-actions'
import WidgetBar from '../WidgetBar.vue'
import WidgetCard from '../WidgetCard.vue'
import WidgetCover from '../WidgetCover.vue'

const { t } = useI18n()
const { data, loading, error, refresh, gaveUp } = useStoryRecap()

const book = computed(() => data.value?.book ?? null)
const beats = computed(() => (data.value?.status === 'ready' ? data.value.beats : []))
const isWriting = computed(() => data.value?.status === 'writing' && !gaveUp.value)
const note = computed(() => {
  if (isWriting.value) return t('dashboard.widgets.whereWereWe.writing')
  return data.value?.status === 'off' ? t('dashboard.widgets.whereWereWe.off') : t('dashboard.widgets.whereWereWe.unavailable')
})
const title = computed(() => book.value?.title ?? t('dashboard.common.untitled'))
const place = computed(() => {
  if (!book.value) return ''
  const percent = formatPercent(Math.round(book.value.progress) / 100)
  return book.value.secondsLeft === null
    ? t('dashboard.widgets.currentlyReading.percentRead', { percent })
    : t('dashboard.widgets.whereWereWe.place', { percent, time: formatSpan(book.value.secondsLeft) })
})
const when = computed(() => (data.value?.lastReadAt ? formatRelativeFromNow(Date.parse(data.value.lastReadAt)) : ''))
/** Chapter numbers line the beats up; a book that names its chapters instead gets no such column. */
const hasNumbers = computed(() => beats.value.every((beat) => beat.chapterNumber !== null))

function chapterOf(beat: StoryRecapBeat): string {
  return t('dashboard.widgets.whereWereWe.chapter', { number: formatNumber(beat.chapterNumber ?? 0) })
}
</script>

<template>
  <WidgetCard
    type="where-were-we"
    :title="t('dashboard.widgets.whereWereWe.title')"
    :loading="loading && !data"
    :error="error && !data"
    :empty="book ? null : t('dashboard.widgets.whereWereWe.empty')"
    :glow="book"
    @retry="refresh"
  >
    <template v-if="when" #side>
      <span class="@[350px]:hidden">{{ when }}</span>
      <span class="hidden @[350px]:inline">{{ t('dashboard.widgets.whereWereWe.lastRead', { when }) }}</span>
    </template>

    <div v-if="book" class="flex min-h-0 flex-1 gap-4.5">
      <RouterLink
        :to="bookLocation(book.bookId)"
        :aria-label="title"
        :class="{ 'hidden @[428px]:block': beats.length > 0 }"
        class="h-39 w-26 shrink-0 rounded-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      >
        <WidgetCover :book="book" class="h-39 w-26 rounded-md" />
      </RouterLink>

      <div v-if="beats.length > 0" class="flex min-w-0 flex-1 flex-col justify-between">
        <ol
          :class="hasNumbers ? 'grid-cols-[auto_minmax(0,1fr)]' : 'grid-cols-[minmax(0,1fr)]'"
          class="mb-1 grid min-h-0 flex-1 auto-rows-fr gap-x-2.5"
        >
          <li
            v-for="(beat, index) in beats"
            :key="index"
            class="relative col-span-full grid grid-cols-subgrid items-baseline ps-5 text-[12.5px] leading-4 text-foreground before:absolute before:start-0 before:top-0.75 before:size-2.5 before:rounded-full before:border-2 before:border-primary after:absolute after:start-1 after:top-3.75 after:-bottom-0.25 after:w-0.5 after:bg-primary/55 last:font-semibold last:before:bg-primary last:after:hidden"
            :title="beat.chapterTitle ?? undefined"
          >
            <span v-if="hasNumbers" class="text-xs font-normal whitespace-nowrap tabular-nums text-muted-foreground">{{ chapterOf(beat) }}</span>
            <span class="line-clamp-2 min-w-0 text-pretty" :title="beat.text">{{ beat.text }}</span>
          </li>
        </ol>
        <div class="flex h-10.5 items-center gap-2.75">
          <WidgetCover :book="book" mini class="h-10.5 w-7 rounded-[2.5px] @[428px]:hidden" />
          <span class="grid min-w-0 flex-1">
            <RouterLink :to="bookLocation(book.bookId)" class="truncate text-[13.5px] font-semibold text-foreground hover:underline">{{
              title
            }}</RouterLink>
            <span class="truncate text-xs tabular-nums text-muted-foreground">{{ place }}</span>
          </span>
          <RouterLink :to="readLocation(book)" :class="WIDGET_MAIN_ACTION">
            <Play :size="14" class="fill-current" aria-hidden="true" />
            {{ t('dashboard.widgets.currentlyReading.continue') }}
          </RouterLink>
        </div>
      </div>

      <div v-else class="flex min-w-0 flex-1 flex-col">
        <h3 :class="WIDGET_BOOK_TITLE">{{ title }}</h3>
        <p v-if="creditText(t, book)" class="truncate text-[13px] text-muted-foreground">{{ creditText(t, book) }}</p>
        <p
          class="mt-2 text-[13px] leading-snug text-foreground"
          :class="{ 'animate-pulse motion-reduce:animate-none': isWriting }"
          aria-live="polite"
        >
          {{ note }}
        </p>
        <div class="mt-auto">
          <p class="mb-1.5 text-xs tabular-nums text-muted-foreground">{{ place }}</p>
          <WidgetBar :progress="book.progress" class="h-1.25" />
          <RouterLink :to="readLocation(book)" :class="[WIDGET_MAIN_ACTION, 'mt-2.5']">
            <Play :size="14" class="fill-current" aria-hidden="true" />
            {{ t('dashboard.widgets.currentlyReading.continue') }}
          </RouterLink>
        </div>
      </div>
    </div>
  </WidgetCard>
</template>
