<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { breakpointsTailwind, useBreakpoints } from '@vueuse/core'
import { CircleCheck, HeartPulse, TriangleAlert } from '@lucide/vue'
import { METADATA_HEALTH_FIELDS, METADATA_RECENT_FETCH_MONTHS, type MetadataFetchAge, type MetadataHealthField } from '@bookorbit/types'
import AppChart from '@/components/charts/AppChart.vue'
import IcuCountText from '@/components/IcuCountText.vue'
import StatisticsCard from '../../shared/components/StatisticsCard.vue'
import StatisticsEmpty from '../../shared/components/StatisticsEmpty.vue'
import StatisticsSegmented from '../../shared/components/StatisticsSegmented.vue'
import { useHoverTip } from '../../shared/composables/useHoverTip'
import { useStatisticsColors, withAlpha } from '../../shared/composables/useStatisticsColors'
import { chartStyle, CHART_FONT, escapeHtml } from '../../shared/lib/chart-style'
import { formatCount, formatShareFloor } from '../../shared/lib/format'
import { useLibraryStatsQuery } from '../composables/useLibraryStatsQuery'
import { lensLink, libraryLensLink } from '../lib/links'
import { completeness, missingByCount } from '../lib/health'
import StatsBar from './StatsBar.vue'
import StatsRow from './StatsRow.vue'

type View = 'all' | 'library'

const RADAR_HUES = [0, 120, -110, 215]

const { t } = useI18n()
const { data, loading, error } = useLibraryStatsQuery('health')
const colors = useStatisticsColors()
const isPhone = useBreakpoints(breakpointsTailwind).smaller('md')
const tip = useHoverTip()
const view = ref<View>('all')

const total = computed(() => data.value?.totalBooks ?? 0)
const hasData = computed(() => total.value > 0)
const libraryIds = computed(() => data.value?.libraryIds ?? [])
const showByLibrary = computed(() => (data.value?.libraries.length ?? 0) > 1)
const byLibrary = computed(() => showByLibrary.value && view.value === 'library')

const fieldLabels = computed<Record<MetadataHealthField, string>>(() => ({
  cover: t('statistics.library.health.fields.cover'),
  authors: t('statistics.library.health.fields.authors'),
  description: t('statistics.library.health.fields.description'),
  genres: t('statistics.library.health.fields.genres'),
  publisher: t('statistics.library.health.fields.publisher'),
  year: t('statistics.library.health.fields.year'),
  language: t('statistics.library.health.fields.language'),
  isbn: t('statistics.library.health.fields.isbn'),
  pages: t('statistics.library.health.fields.pages'),
}))

const gapLabels = computed<Record<MetadataHealthField, string>>(() => ({
  cover: t('statistics.library.health.gap.cover'),
  authors: t('statistics.library.health.gap.authors'),
  description: t('statistics.library.health.gap.description'),
  genres: t('statistics.library.health.gap.genres'),
  publisher: t('statistics.library.health.gap.publisher'),
  year: t('statistics.library.health.gap.year'),
  language: t('statistics.library.health.gap.language'),
  isbn: t('statistics.library.health.gap.isbn'),
  pages: t('statistics.library.health.gap.pages'),
}))

const viewOptions = computed(() => [
  { value: 'all' as const, label: t('statistics.library.health.view.all') },
  { value: 'library' as const, label: t('statistics.library.health.view.library') },
])

const missing = computed(() => (data.value ? missingByCount(data.value.missing) : []))
const worst = computed(() => missing.value.find((entry) => entry.count > 0) ?? null)
const missingMax = computed(() => Math.max(0, ...missing.value.map((entry) => entry.count)))

const grades = computed(() => {
  const d = data.value
  if (!d) return []
  const c = colors.value
  const fills: Record<string, string> = {
    excellent: c.accent,
    great: withAlpha(c.accent, 0.78),
    good: withAlpha(c.accent, 0.55),
    fair: withAlpha(c.warning, 0.75),
    poor: c.warning,
  }
  return d.grades.map((grade) => ({
    ...grade,
    name: t(`statistics.library.health.grades.${grade.grade}`),
    color: fills[grade.grade] ?? c.accent,
    to: lensLink({ kind: 'score', low: grade.low, high: grade.high }, libraryIds.value),
  }))
})
const gradeMax = computed(() => Math.max(0, ...grades.value.map((grade) => grade.books)))

const freshness = computed(() => {
  const d = data.value
  if (!d) return []
  const rows: Array<{ age: MetadataFetchAge; label: string; count: number }> = [
    { age: 'never', label: t('statistics.library.health.fresh.never'), count: d.freshness.never },
    { age: 'recent', label: t('statistics.library.health.fresh.recent', { months: METADATA_RECENT_FETCH_MONTHS }), count: d.freshness.recent },
    { age: 'stale', label: t('statistics.library.health.fresh.stale', { months: METADATA_RECENT_FETCH_MONTHS }), count: d.freshness.stale },
  ]
  return rows
    .filter((row) => row.age !== 'stale' || row.count > 0)
    .map((row) => ({ ...row, to: lensLink({ kind: 'fetched', age: row.age }, libraryIds.value) }))
})

const filesMissingLink = computed(() => lensLink({ kind: 'files', state: 'missing' }, libraryIds.value))

/** Detail columns of the by-library grid: the ones some book misses, most missed first. */
const gridFields = computed(() => missing.value.filter((entry) => entry.count > 0))
const gridStyle = computed(() => ({
  gridTemplateColumns: `minmax(84px, 1.2fr) repeat(${gridFields.value.length}, minmax(${isPhone.value ? 44 : 52}px, 1fr))`,
}))

function cellBackground(count: number, libraryTotal: number): string {
  const c = colors.value
  if (count === 0 || libraryTotal === 0) return withAlpha(c.mutedForeground, 0.08)
  return withAlpha(c.warning, 0.14 + 0.6 * (count / libraryTotal))
}

function cellLabel(library: string, field: MetadataHealthField, count: number, libraryTotal: number): string {
  return t('statistics.library.health.cellLabel', { library, field: fieldLabels.value[field], count, total: libraryTotal })
}

function showLibraryTip(event: MouseEvent, name: string, books: number) {
  tip.show(event, { title: name, lines: [{ text: t('statistics.library.books', { count: books }), muted: true }] })
}

function moveTip(event: MouseEvent) {
  tip.move(event)
}

function hideTip() {
  tip.hide()
}

const radarSets = computed(() => {
  const d = data.value
  if (!d) return []
  const c = colors.value
  if (!byLibrary.value) return [{ name: t('statistics.library.health.allLibraries'), values: completeness(d.missing, d.totalBooks), color: c.accent }]
  return d.libraries.slice(0, RADAR_HUES.length).map((library, index) => ({
    name: library.name,
    values: completeness(library.missing, library.totalBooks),
    color: c.hue(RADAR_HUES[index]!),
  }))
})

const radarOption = computed(() => {
  const c = colors.value
  const { tooltip } = chartStyle(c)
  const sets = radarSets.value
  const many = sets.length > 1
  return {
    tooltip: {
      ...tooltip,
      formatter: (p: { name: string; value: number[] }) =>
        `<b>${escapeHtml(p.name)}</b>${METADATA_HEALTH_FIELDS.map(
          (field, i) => `<br>${escapeHtml(fieldLabels.value[field])} <span style="color:${c.mutedForeground}">${p.value[i]}%</span>`,
        ).join('')}`,
    },
    radar: {
      indicator: METADATA_HEALTH_FIELDS.map((field) => ({ name: fieldLabels.value[field], max: 100 })),
      radius: isPhone.value ? '60%' : '64%',
      center: ['50%', '52%'],
      splitNumber: 4,
      axisName: { color: c.mutedForeground, fontSize: 11, fontFamily: CHART_FONT },
      splitArea: { show: false },
      splitLine: { lineStyle: { color: withAlpha(c.border, 0.9) } },
      axisLine: { lineStyle: { color: withAlpha(c.border, 0.9) } },
    },
    series: [
      {
        type: 'radar',
        data: sets.map((set) => ({
          name: set.name,
          value: set.values,
          symbol: 'circle',
          symbolSize: 4,
          lineStyle: { width: 2, color: set.color },
          itemStyle: { color: set.color },
          areaStyle: { color: withAlpha(set.color, many ? 0.08 : 0.22) },
        })),
      },
    ],
  }
})

const radarSummary = computed(() =>
  radarSets.value
    .map((set) => `${set.name}: ${METADATA_HEALTH_FIELDS.map((field, i) => `${fieldLabels.value[field]} ${set.values[i]}%`).join(', ')}`)
    .join('. '),
)
</script>

<template>
  <StatisticsCard
    :title="t('statistics.library.health.title')"
    :icon="HeartPulse"
    :hue="140"
    :loading="loading && !data"
    :error="error && !data"
    :skeleton-height="300"
  >
    <StatisticsEmpty
      v-if="!hasData"
      :icon="HeartPulse"
      :title="t('statistics.library.health.empty.title')"
      :text="t('statistics.library.health.empty.text')"
    />
    <div v-else-if="data" class="@container">
      <div
        class="grid items-start gap-7 @max-[900px]:grid-cols-2 @max-[600px]:grid-cols-1 @max-[600px]:gap-5"
        :class="byLibrary ? 'grid-cols-[minmax(0,0.72fr)_minmax(0,1.6fr)]' : 'grid-cols-[minmax(0,0.72fr)_minmax(0,0.92fr)_minmax(0,1.2fr)]'"
      >
        <div class="min-w-0">
          <h4 class="text-muted-foreground m-0 mb-2 flex min-h-6 items-center text-xs font-semibold">{{ t('statistics.library.health.score') }}</h4>
          <div class="flex items-baseline gap-2.5">
            <b class="text-foreground text-[34px] leading-[38px] font-[650] tracking-[-0.02em] tabular-nums">{{
              data.medianScore === null ? '-' : formatCount(data.medianScore)
            }}</b>
            <span class="text-muted-foreground text-[12.5px]">{{ t('statistics.library.health.scoreCaption', { max: formatCount(100) }) }}</span>
          </div>
          <div class="mt-3 grid gap-0.5">
            <StatsRow
              v-for="grade in grades"
              :key="grade.grade"
              :to="grade.to"
              :label="t('statistics.library.health.gradeLabel', { grade: grade.name, low: grade.low, high: grade.high, count: grade.books })"
              class="grid-cols-[92px_minmax(0,1fr)_78px_14px]"
            >
              <span class="truncate">{{ grade.name }}</span>
              <StatsBar :value="grade.books" :max="gradeMax" :color="grade.color" />
              <span class="text-muted-foreground text-end whitespace-nowrap tabular-nums"
                ><b class="text-foreground font-semibold">{{ formatCount(grade.books) }}</b> · {{ formatShareFloor(grade.books, total) }}</span
              >
            </StatsRow>
          </div>
          <div class="mt-3.5 grid gap-0.5 border-t pt-3">
            <StatsRow v-for="row in freshness" :key="row.age" :to="row.to" class="grid-cols-[minmax(0,1fr)_auto_14px]">
              <span class="truncate">{{ row.label }}</span>
              <span class="text-muted-foreground text-end whitespace-nowrap tabular-nums"
                ><b class="text-foreground font-semibold">{{ formatCount(row.count) }}</b> · {{ formatShareFloor(row.count, total) }}</span
              >
            </StatsRow>
            <StatsRow v-if="data.filesMissing > 0" :to="filesMissingLink" class="grid-cols-[minmax(0,1fr)_auto_14px]">
              <span class="flex min-w-0 items-center gap-1.5">
                <TriangleAlert class="text-warning size-3.5 shrink-0" aria-hidden="true" />
                <span class="truncate">{{ t('statistics.library.health.filesMissing') }}</span>
              </span>
              <span class="text-muted-foreground text-end whitespace-nowrap tabular-nums"
                ><b class="text-foreground font-semibold">{{ formatCount(data.filesMissing) }}</b> ·
                {{ formatShareFloor(data.filesMissing, total) }}</span
              >
            </StatsRow>
          </div>
        </div>

        <div class="min-w-0">
          <h4 class="text-muted-foreground m-0 mb-2 flex min-h-6 items-center text-xs font-semibold">
            {{ t('statistics.library.health.radarTitle') }}
          </h4>
          <div class="relative min-h-[270px] max-md:min-h-[250px]" role="img" :aria-label="radarSummary">
            <AppChart :option="radarOption" :update-options="{ notMerge: true }" autoresize class="absolute inset-0" />
          </div>
          <div class="mt-1.5 flex flex-wrap justify-center gap-x-3.5 gap-y-1 text-xs">
            <template v-if="radarSets.length > 1">
              <span v-for="set in radarSets" :key="set.name" class="text-foreground inline-flex items-center gap-1.5"
                ><i class="size-2.5 rounded-[3px]" :style="{ background: set.color }" aria-hidden="true" />{{ set.name }}</span
              >
            </template>
            <span v-else class="text-muted-foreground">{{ t('statistics.library.health.radarHint') }}</span>
          </div>
        </div>

        <div class="min-w-0 @max-[900px]:col-span-full" :class="byLibrary && 'col-span-full'">
          <div class="text-muted-foreground mb-2 flex min-h-6 items-center justify-between gap-3 text-xs font-semibold">
            <h4 class="m-0 text-xs font-semibold">{{ t('statistics.library.health.missingTitle') }}</h4>
            <StatisticsSegmented v-if="showByLibrary" v-model="view" :options="viewOptions" :label="t('statistics.library.health.view.label')" />
          </div>

          <div v-if="!byLibrary" class="grid gap-0.5">
            <template v-for="entry in missing" :key="entry.field">
              <StatsRow
                v-if="entry.count > 0"
                :to="lensLink({ kind: 'missing', field: entry.field }, libraryIds)"
                class="grid-cols-[96px_minmax(0,1fr)_118px_14px] @max-[480px]:grid-cols-[88px_minmax(0,1fr)_108px_14px]"
              >
                <span class="truncate">{{ fieldLabels[entry.field] }}</span>
                <StatsBar :value="entry.count" :max="missingMax" :color="withAlpha(colors.warning, 0.85)" />
                <span class="text-muted-foreground text-end whitespace-nowrap tabular-nums">
                  <IcuCountText keypath="statistics.library.books" :count="entry.count"
                    ><template #count="{ value }"
                      ><b class="text-foreground font-semibold">{{ value }}</b></template
                    ></IcuCountText
                  >
                  · {{ formatShareFloor(entry.count, total) }}</span
                >
              </StatsRow>
              <div
                v-else
                class="text-muted-foreground -mx-1.5 grid h-[30px] grid-cols-[96px_minmax(0,1fr)] items-center gap-2.5 px-1.5 text-[12.5px] @max-[480px]:grid-cols-[88px_minmax(0,1fr)]"
              >
                <span class="truncate">{{ fieldLabels[entry.field] }}</span>
                <span class="flex items-center gap-[7px]"
                  ><CircleCheck class="text-primary size-3.5 shrink-0" aria-hidden="true" />{{ t('statistics.library.health.onEveryBook') }}</span
                >
              </div>
            </template>
          </div>

          <template v-else>
            <p v-if="gridFields.length === 0" class="text-muted-foreground m-0 flex items-center gap-[7px] text-[12.5px]">
              <CircleCheck class="text-primary size-3.5 shrink-0" aria-hidden="true" />{{ t('statistics.library.health.nothingMissing') }}
            </p>
            <div
              v-else
              class="grid items-center gap-[3px] overflow-x-auto text-[11.5px]"
              :style="gridStyle"
              role="table"
              :aria-label="t('statistics.library.health.gridLabel')"
            >
              <div role="row" class="contents">
                <span role="columnheader"
                  ><span class="sr-only">{{ t('statistics.library.health.libraryColumn') }}</span></span
                >
                <span
                  v-for="entry in gridFields"
                  :key="entry.field"
                  role="columnheader"
                  class="text-muted-foreground pb-0.5 text-center whitespace-nowrap"
                  >{{ fieldLabels[entry.field] }}</span
                >
              </div>
              <div v-for="library in data.libraries" :key="library.libraryId" role="row" class="contents">
                <span
                  role="rowheader"
                  class="text-foreground truncate pe-2 text-[12.5px]"
                  @mouseenter="showLibraryTip($event, library.name, library.totalBooks)"
                  @mousemove="moveTip"
                  @mouseleave="hideTip"
                  >{{ library.name }}</span
                >
                <span v-for="entry in gridFields" :key="entry.field" role="cell" class="min-w-0">
                  <RouterLink
                    v-if="library.missing[entry.field] > 0"
                    :to="libraryLensLink({ kind: 'missing', field: entry.field }, library.libraryId)"
                    :aria-label="cellLabel(library.name, entry.field, library.missing[entry.field], library.totalBooks)"
                    class="text-foreground focus-visible:outline-ring grid h-[26px] place-items-center rounded-[5px] no-underline tabular-nums hover:outline-foreground hover:outline-[1.5px] hover:outline-solid focus-visible:outline-2"
                    :style="{ background: cellBackground(library.missing[entry.field], library.totalBooks) }"
                    >{{ formatCount(library.missing[entry.field]) }}</RouterLink
                  >
                  <span
                    v-else
                    class="text-muted-foreground grid h-[26px] place-items-center rounded-[5px] tabular-nums"
                    :style="{ background: cellBackground(0, library.totalBooks) }"
                    >{{ formatCount(0) }}</span
                  >
                </span>
              </div>
            </div>
            <div class="text-muted-foreground mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 text-xs">
              <span>{{ t('statistics.library.health.gridHint') }}</span>
              <span v-if="data.moreLibraries > 0">{{ t('statistics.library.moreLibraries', { count: data.moreLibraries }) }}</span>
            </div>
          </template>
        </div>
      </div>
    </div>

    <template #insight>
      <template v-if="!hasData">{{ t('statistics.library.health.insight.empty') }}</template>
      <i18n-t
        v-else-if="worst"
        :keypath="data?.medianScore === null ? 'statistics.library.health.insight.gapOnly' : 'statistics.library.health.insight.gap'"
        tag="span"
        scope="global"
      >
        <template #score
          ><b>{{ formatCount(data?.medianScore ?? 0) }}</b></template
        >
        <template #field
          ><b>{{ gapLabels[worst.field] }}</b></template
        >
        <template #books>{{ t('statistics.library.books', { count: worst.count }) }}</template>
      </i18n-t>
      <i18n-t v-else-if="data?.medianScore !== null" keypath="statistics.library.health.insight.complete" tag="span" scope="global">
        <template #score
          ><b>{{ formatCount(data?.medianScore ?? 0) }}</b></template
        >
      </i18n-t>
      <template v-else>{{ t('statistics.library.health.insight.completeOnly') }}</template>
    </template>
  </StatisticsCard>
</template>
