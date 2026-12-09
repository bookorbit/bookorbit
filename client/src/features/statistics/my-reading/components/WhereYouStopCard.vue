<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { TrendingUp } from '@lucide/vue'
import type { StopFunnel, StopMedium, StopStage, StoppedBooksResponse, WhereYouStopResponse } from '@bookorbit/types'
import { READING_STATS_ROLLING_PERIOD } from '@bookorbit/types'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import StatisticsCard from '../../shared/components/StatisticsCard.vue'
import StatisticsCover from '../../shared/components/StatisticsCover.vue'
import StatisticsEmpty from '../../shared/components/StatisticsEmpty.vue'
import StatisticsSegmented from '../../shared/components/StatisticsSegmented.vue'
import { useStatisticsColors, withAlpha } from '../../shared/composables/useStatisticsColors'
import { fetchMyReading, myReadingUrl, useMyReadingPeriod, useMyReadingQuery } from '../composables/useMyReadingQuery'
import { useHoverTip } from '../../shared/composables/useHoverTip'
import { useStatisticsConfig } from '../../composables/useStatisticsConfig'
import { formatCount, formatShare } from '../../shared/lib/format'

const STAGES: StopStage[] = ['before-25', '25-to-50', '50-to-75', 'after-75']
const STAGE_KEYS: Record<StopStage, string> = { 'before-25': 'before25', '25-to-50': 'from25', '50-to-75': 'from50', 'after-75': 'after75' }
const PREVIOUS_MINIMUM = 5

const { t } = useI18n()
const { data, loading, error } = useMyReadingQuery<WhereYouStopResponse>('where-you-stop')
const { period: periodParam } = useMyReadingPeriod()
const { filters } = useStatisticsConfig()
const colors = useStatisticsColors()
const tip = useHoverTip()
const medium = ref<StopMedium>('all')

const mediumOptions = computed(() => [
  { value: 'all' as const, label: t('statistics.myReading.stop.medium.all') },
  { value: 'reading' as const, label: t('statistics.myReading.medium.reading') },
  { value: 'listening' as const, label: t('statistics.myReading.medium.listening') },
])

const period = computed(() => data.value?.period ?? null)
const isRolling = computed(() => period.value?.key === READING_STATS_ROLLING_PERIOD)
const funnel = computed<StopFunnel | null>(() => data.value?.current[medium.value] ?? null)
const previous = computed<StopFunnel | null>(() => {
  const p = data.value?.previous[medium.value]
  return p && p.started >= PREVIOUS_MINIMUM ? p : null
})
const hasData = computed(() => (data.value?.current.all.started ?? 0) > 0)

function valuesOf(f: StopFunnel): number[] {
  return [f.started, f.reached25, f.reached50, f.reached75, f.finished]
}

const rows = computed(() => {
  const f = funnel.value
  if (!f) return []
  const values = valuesOf(f)
  const prev = previous.value ? valuesOf(previous.value) : null
  const color = medium.value === 'listening' ? colors.value.second : colors.value.accent
  const names = [
    t('statistics.myReading.stop.rows.started'),
    t('statistics.myReading.stop.rows.p25'),
    t('statistics.myReading.stop.rows.p50'),
    t('statistics.myReading.stop.rows.p75'),
    t('statistics.myReading.stop.rows.finished'),
  ]
  return values.map((value, index) => {
    const part = f.started ? value / f.started : 0
    return {
      name: names[index]!,
      value,
      width: `${(part * 100).toFixed(1)}%`,
      fill: withAlpha(color, 0.35 + 0.65 * part),
      label: formatShare(value, f.started),
      previous: prev && prev[0] ? prev[index]! / prev[0] : null,
    }
  })
})

const drops = computed(() => {
  const f = funnel.value
  if (!f) return []
  const values = valuesOf(f)
  return STAGES.map((stage, index) => ({ stage, count: values[index]! - values[index + 1]! }))
})
const biggestDrop = computed(() => drops.value.reduce<(typeof drops.value)[number] | null>((a, b) => (!a || b.count > a.count ? b : a), null))

const previousLabel = computed(() => (isRolling.value ? t('statistics.myReading.stop.previousRolling') : String(Number(period.value?.key ?? 0) - 1)))
const footKey = computed(() => {
  const base = isRolling.value ? 'statistics.myReading.stop.foot.rolling' : 'statistics.myReading.stop.foot.year'
  return previous.value ? `${base}Ticks` : base
})

function handleTickOver(event: MouseEvent) {
  const index = Number((event.currentTarget as HTMLElement).dataset.index)
  const share = rows.value[index]?.previous
  if (share === null || share === undefined) return
  tip.show(event, { title: previousLabel.value, lines: [{ text: t('statistics.myReading.stop.tickTip', { share: formatShare(share, 1) }) }] })
}

function handleTickMove(event: MouseEvent) {
  tip.move(event)
}

function handleTickLeave() {
  tip.hide()
}

// ---- The books that stopped at one stage ----
const openStage = ref<StopStage | null>(null)
const stopped = shallowRef<StoppedBooksResponse | null>(null)
const stoppedLoading = ref(false)
const stoppedError = ref(false)

async function loadStage(stage: StopStage) {
  stopped.value = null
  stoppedError.value = false
  stoppedLoading.value = true
  try {
    const url = myReadingUrl('where-you-stop/books', {
      period: periodParam.value,
      libraryIds: filters.value.libraryIds,
      extra: { stage, medium: medium.value },
    })
    const result = await fetchMyReading<StoppedBooksResponse>(url)
    if (openStage.value === stage) stopped.value = result
  } catch {
    if (openStage.value === stage) stoppedError.value = true
  } finally {
    if (openStage.value === stage) stoppedLoading.value = false
  }
}

function handleStageOpen(stage: StopStage, open: boolean) {
  openStage.value = open ? stage : null
  if (open) void loadStage(stage)
}
</script>

<template>
  <StatisticsCard
    :title="t('statistics.myReading.stop.title')"
    :icon="TrendingUp"
    :hue="315"
    :loading="loading && !data"
    :error="error && !data"
    :skeleton-height="230"
  >
    <template v-if="hasData" #controls>
      <StatisticsSegmented v-model="medium" :options="mediumOptions" :label="t('statistics.myReading.stop.medium.label')" />
    </template>

    <StatisticsEmpty
      v-if="!hasData"
      :icon="TrendingUp"
      :title="t('statistics.myReading.stop.empty.title')"
      :text="t('statistics.myReading.stop.empty.text')"
    />
    <template v-else>
      <div class="grid gap-1">
        <template v-for="(row, index) in rows" :key="row.name">
          <div class="grid h-[30px] grid-cols-[74px_minmax(0,1fr)_92px] items-center gap-3">
            <span class="text-foreground text-[12.5px]">{{ row.name }}</span>
            <span class="bg-muted relative h-3.5 rounded-[4px]">
              <i class="absolute inset-y-0 start-0 rounded-[4px]" :style="{ width: row.width, background: row.fill }" />
              <u
                v-if="row.previous !== null"
                :data-index="index"
                class="bg-foreground absolute -top-1 -bottom-1 w-0.5 rounded-[1px] no-underline"
                :style="{ insetInlineStart: `calc(${(row.previous * 100).toFixed(1)}% - 1px)` }"
                :aria-label="`${previousLabel}: ${t('statistics.myReading.stop.tickTip', { share: formatShare(row.previous, 1) })}`"
                @mouseenter="handleTickOver"
                @mousemove="handleTickMove"
                @mouseleave="handleTickLeave"
              />
            </span>
            <span class="text-foreground text-end text-[12.5px] whitespace-nowrap tabular-nums">
              {{ row.label }} <span class="text-muted-foreground">· {{ formatCount(row.value) }}</span>
            </span>
          </div>
          <div v-if="index < drops.length" class="text-muted-foreground ms-[86px] flex h-4 items-center gap-1.5 text-[11.5px]">
            <Popover :open="openStage === drops[index]!.stage" @update:open="handleStageOpen(drops[index]!.stage, $event)">
              <PopoverTrigger as-child>
                <button
                  type="button"
                  :disabled="drops[index]!.count === 0"
                  :class="[
                    'hover:text-foreground focus-visible:outline-ring cursor-pointer border-0 bg-transparent p-0 underline decoration-dotted underline-offset-[3px] focus-visible:outline-2 disabled:cursor-default disabled:no-underline',
                    drops[index]!.stage === biggestDrop?.stage ? 'text-foreground font-semibold' : 'text-muted-foreground',
                  ]"
                >
                  {{ t(`statistics.myReading.stop.stopped.${STAGE_KEYS[drops[index]!.stage]}`, { count: drops[index]!.count }) }}
                </button>
              </PopoverTrigger>
              <PopoverContent align="start" class="w-80 p-0">
                <div class="border-b px-3 py-2.5 text-[13px] font-semibold">
                  {{ t(`statistics.myReading.stop.stopped.${STAGE_KEYS[drops[index]!.stage]}`, { count: drops[index]!.count }) }}
                </div>
                <div v-if="stoppedLoading" class="text-muted-foreground px-3 py-4 text-xs" role="status">{{ t('statistics.myReading.loading') }}</div>
                <div v-else-if="stoppedError" class="text-muted-foreground px-3 py-4 text-xs" role="status">{{ t('statistics.card.loadError') }}</div>
                <ul v-else-if="stopped" class="m-0 max-h-80 list-none overflow-y-auto p-1">
                  <li v-for="book in stopped.books" :key="book.bookId">
                    <RouterLink
                      :to="{ name: 'book-detail', params: { bookId: book.bookId } }"
                      class="hover:bg-muted focus-visible:outline-ring grid grid-cols-[24px_minmax(0,1fr)_auto] items-center gap-2.5 rounded-md px-2 py-1.5 focus-visible:outline-2"
                    >
                      <StatisticsCover
                        :book-id="book.bookId"
                        :title="book.title"
                        :has-cover="book.hasCover"
                        :cover-version="book.coverVersion"
                        class="bg-muted h-9 w-6 rounded-[3px] text-[11px]"
                      />
                      <span class="text-foreground truncate text-[12.5px]">{{ book.title || t('statistics.myReading.untitled') }}</span>
                      <span class="text-muted-foreground text-xs tabular-nums">{{ formatShare(book.progress, 100) }}</span>
                    </RouterLink>
                  </li>
                  <li v-if="stopped.total > stopped.books.length" class="text-muted-foreground px-2 py-1.5 text-xs">
                    {{ t('statistics.myReading.stop.andMore', { count: stopped.total - stopped.books.length }) }}
                  </li>
                </ul>
              </PopoverContent>
            </Popover>
          </div>
        </template>
      </div>
      <div class="text-muted-foreground mt-2.5 text-xs">{{ t(footKey, { year: period?.key, previous: previousLabel }) }}</div>
    </template>

    <template #insight>
      <template v-if="!hasData || !biggestDrop || !funnel">{{ t('statistics.myReading.stop.insight.empty') }}</template>
      <i18n-t v-else keypath="statistics.myReading.stop.insight.biggest" tag="span" scope="global">
        <template #stage
          ><b>{{ t(`statistics.myReading.stop.stages.${STAGE_KEYS[biggestDrop.stage]}`) }}</b></template
        >
        <template #count>{{ formatCount(biggestDrop.count) }}</template>
        <template #total>{{ formatCount(funnel.started) }}</template>
      </i18n-t>
    </template>
  </StatisticsCard>
</template>
