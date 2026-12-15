<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { useElementSize } from '@vueuse/core'
import { Check } from '@lucide/vue'
import type { ChallengeBook, ChallengeType } from '@bookorbit/types'

import { formatDate, formatNumber, formatPercent } from '@/i18n/formatters'
import { formatSpan } from '@/features/statistics/shared/lib/format'
import { fetchMonthlyChallenge } from '../../api/dashboard-widget.api'
import { useWidgetData } from '../../composables/useWidgetData'
import { bookLocation } from '../../lib/book-links'
import { coverRow } from '../../lib/cover-row'
import WidgetBar from '../WidgetBar.vue'
import WidgetCard from '../WidgetCard.vue'
import WidgetCover from '../WidgetCover.vue'

const ROW = { height: 156, minHeight: 138, gap: 8 }
/** What the words about the month need beside the covers. */
const WORDS_WIDTH = 136
/** Room for covers in the narrowest card, until the card has been measured. */
const NARROW_ROW = 328

const GOAL_KEYS: Record<ChallengeType, string> = {
  'short-read': 'shortRead',
  'genre-explorer': 'genreExplorer',
  'finish-oldest': 'finishOldest',
  'streak-builder': 'streakBuilder',
  'new-author': 'newAuthor',
  'page-milestone': 'pageMilestone',
}
/** These are won a step at a time, so the card always says how far along the month is. */
const COUNTED: ReadonlySet<ChallengeType> = new Set<ChallengeType>(['streak-builder', 'page-milestone'])

const { t } = useI18n()
const { data, loading, error, refresh } = useWidgetData(fetchMonthlyChallenge)

const monthName = computed(() => {
  const now = new Date()
  return formatDate(Date.UTC(data.value?.year ?? now.getFullYear(), (data.value?.month ?? now.getMonth() + 1) - 1, 15), {
    month: 'long',
    timeZone: 'UTC',
  })
})
const goal = computed(() => (data.value ? t(`dashboard.widgets.monthlyChallenge.goals.${GOAL_KEYS[data.value.challengeType]}`) : ''))

const rowEl = ref<HTMLElement | null>(null)
const { width: rowWidth } = useElementSize(rowEl)
const width = computed(() => rowWidth.value || NARROW_ROW)
const offered = computed(() => data.value?.books?.length ?? 0)
const fullRow = computed(() => coverRow(offered.value, width.value, ROW))
const roomLeft = computed(() => width.value - offered.value * (fullRow.value.width + ROW.gap))
const showsProgress = computed(() => data.value !== null && (COUNTED.has(data.value.challengeType) || roomLeft.value >= WORDS_WIDTH))
const row = computed(() => (showsProgress.value ? coverRow(offered.value, width.value - WORDS_WIDTH, ROW) : fullRow.value))
const books = computed(() => (data.value?.books ?? []).slice(0, row.value.count))
const progress = computed(() => (data.value ? (data.value.progress / data.value.target) * 100 : 0))

function titleOf(book: ChallengeBook): string {
  return book.title ?? t('dashboard.common.untitled')
}

function tagOf(book: ChallengeBook): string {
  if (book.secondsLeft !== null) return formatSpan(book.secondsLeft)
  return book.progress > 0 ? formatPercent(Math.round(book.progress) / 100) : ''
}

function labelOf(book: ChallengeBook): string {
  const tag = tagOf(book)
  return tag ? t('dashboard.widgets.monthlyChallenge.startBook', { title: titleOf(book), time: tag }) : titleOf(book)
}
</script>

<template>
  <WidgetCard
    type="monthly-challenge"
    :title="t('dashboard.widgets.monthlyChallenge.monthTitle', { month: monthName })"
    :short-title="t('dashboard.widgets.monthlyChallenge.shortTitle')"
    :loading="loading && !data"
    :error="error && !data"
    skeleton="covers"
    @retry="refresh"
  >
    <template #side>
      <span v-if="data?.completed" class="inline-flex items-center gap-1 font-semibold text-foreground">
        <Check :size="13" class="text-primary" aria-hidden="true" />
        {{ t('dashboard.widgets.monthlyChallenge.done') }}
      </span>
      <template v-else>{{ goal }}</template>
    </template>

    <div v-if="data" ref="rowEl" class="flex min-h-0 flex-1 items-end" :style="{ gap: `${row.gap}px` }">
      <RouterLink
        v-for="book in books"
        :key="book.bookId"
        :to="bookLocation(book.bookId)"
        :title="titleOf(book)"
        :aria-label="labelOf(book)"
        :style="{ width: `${row.width}px`, height: `${row.height}px` }"
        class="group/book relative shrink-0 rounded-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      >
        <WidgetCover
          :book="book"
          class="size-full rounded-md transition-transform duration-150 group-hover/book:-translate-y-0.75 motion-reduce:transform-none"
        />
        <span
          v-if="tagOf(book)"
          class="absolute end-1.25 bottom-1.25 h-5.25 rounded-[5px] bg-black/90 px-1.75 text-xs leading-5.25 font-[650] tabular-nums text-white"
          aria-hidden="true"
          >{{ tagOf(book) }}</span
        >
      </RouterLink>

      <div v-if="showsProgress" class="ms-1.5 flex min-w-0 flex-1 flex-col justify-between self-stretch">
        <p class="text-[15px] leading-snug font-semibold text-balance text-foreground">{{ data.description }}</p>
        <div>
          <i18n-t
            keypath="dashboard.widgets.monthlyChallenge.progress"
            tag="p"
            scope="global"
            class="mb-3 flex items-baseline gap-1.5 text-[13px] leading-none whitespace-pre text-muted-foreground"
          >
            <template #done
              ><b class="text-[30px] leading-[0.8] font-[750] tracking-[-0.03em] text-foreground">{{ formatNumber(data.progress) }}</b></template
            >
            <template #target>{{ formatNumber(data.target) }}</template>
          </i18n-t>
          <WidgetBar :progress="progress" class="h-1.75" />
        </div>
      </div>
    </div>
  </WidgetCard>
</template>
