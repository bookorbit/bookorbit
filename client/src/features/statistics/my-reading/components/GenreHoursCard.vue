<script setup lang="ts">
import { computed, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { LibraryBig } from '@lucide/vue'
import type { GenreHoursResponse } from '@bookorbit/types'
import AppChart from '@/components/charts/AppChart.vue'
import StatisticsCard from '../../shared/components/StatisticsCard.vue'
import StatisticsEmpty from '../../shared/components/StatisticsEmpty.vue'
import { useStatisticsColors, withAlpha } from '../../shared/composables/useStatisticsColors'
import { useMyReadingQuery } from '../composables/useMyReadingQuery'
import { CHART_FONT, chartStyle, escapeHtml } from '../../shared/lib/chart-style'
import { formatHours, formatShare, formatSpan } from '../../shared/lib/format'

const GENRE_HUES = [0, 72, 144, 216, 288, 36, 108]

const { t } = useI18n()
const router = useRouter()
const { data, loading, error } = useMyReadingQuery<GenreHoursResponse>('genre-hours')
const colors = useStatisticsColors()
const chartRef = useTemplateRef<InstanceType<typeof AppChart>>('chart')

const total = computed(() => data.value?.totalSeconds ?? 0)
const hasData = computed(() => total.value > 0)

interface SunburstNode {
  name: string
  value: number
  bookId?: number
  itemStyle?: { color: string }
  children?: SunburstNode[]
}

const nodes = computed<SunburstNode[]>(() => {
  const d = data.value
  if (!d) return []
  const c = colors.value
  let next = 0
  const result: SunburstNode[] = d.genres.map((genre) => {
    const color = genre.name === null ? withAlpha(c.mutedForeground, 0.55) : c.hue(GENRE_HUES[next++ % GENRE_HUES.length]!)
    const children: SunburstNode[] = genre.authors.map((author) => ({
      name: author.name ?? t('statistics.myReading.unknownAuthor'),
      value: author.seconds,
      itemStyle: { color },
      children: author.books.map((book) => ({
        name: book.title || t('statistics.myReading.untitled'),
        value: book.seconds,
        bookId: book.bookId,
        itemStyle: { color },
      })),
    }))
    if (genre.moreAuthorsCount > 0) {
      children.push({
        name: t('statistics.myReading.genres.moreAuthors', { count: genre.moreAuthorsCount }),
        value: genre.moreAuthorsSeconds,
        itemStyle: { color },
      })
    }
    return { name: genre.name ?? t('statistics.myReading.genres.noGenre'), value: genre.seconds, itemStyle: { color }, children }
  })
  if (d.moreGenresCount > 0) {
    result.push({
      name: t('statistics.myReading.genres.moreGenres', { count: d.moreGenresCount }),
      value: d.moreGenresSeconds,
      itemStyle: { color: withAlpha(c.mutedForeground, 0.3) },
    })
  }
  return result
})

const option = computed(() => {
  const c = colors.value
  const { tooltip } = chartStyle(c)
  return {
    tooltip: {
      ...tooltip,
      formatter: (p: { value: number; treePathInfo: Array<{ name: string }> }) =>
        `<b>${escapeHtml(
          p.treePathInfo
            .slice(1)
            .map((step) => step.name)
            .join(' › '),
        )}</b><br>${t('statistics.myReading.genres.tip', { time: formatSpan(p.value), share: formatShare(p.value, total.value) })}`,
    },
    series: {
      type: 'sunburst',
      data: nodes.value,
      radius: ['34%', '96%'],
      sort: undefined,
      nodeClick: 'rootToNode',
      itemStyle: { borderColor: c.card, borderWidth: 2, borderRadius: 3 },
      // Hover lifts only the slice under the pointer: dimming the rest flashes the whole wheel as the pointer
      // crosses slices, and the tooltip already names the path.
      emphasis: { focus: 'none' },
      levels: [
        {},
        {
          r0: '34%',
          r: '62%',
          label: { rotate: 'tangential', fontSize: 10.5, fontFamily: CHART_FONT, color: '#fff', minAngle: 22, overflow: 'truncate', width: 60 },
        },
        {
          r0: '62%',
          r: '81%',
          label: { show: false },
          itemStyle: { opacity: 0.72 },
          emphasis: { label: { show: false }, itemStyle: { opacity: 1 } },
        },
        {
          r0: '81%',
          r: '96%',
          label: { show: false },
          itemStyle: { opacity: 0.48 },
          emphasis: { label: { show: false }, itemStyle: { opacity: 1 } },
        },
      ],
    },
  }
})

const legend = computed(() =>
  nodes.value.map((node) => ({
    name: node.name,
    color: node.itemStyle?.color ?? colors.value.accent,
    value: `${formatHours(node.value)} · ${formatShare(node.value, total.value)}`,
  })),
)

const insight = computed(() => {
  const d = data.value
  if (!d) return null
  const lead = d.genres.find((g) => g.name !== null)
  const none = d.genres.find((g) => g.name === null)
  return { lead: lead ? { name: lead.name!, hours: formatHours(lead.seconds) } : null, none: none ? formatHours(none.seconds) : null }
})

function zoomTo(name: string) {
  chartRef.value?.instance?.dispatchAction({ type: 'sunburstRootToNode', targetNode: name })
}

function handleChartClick(params: { data?: { bookId?: number } }) {
  const bookId = params.data?.bookId
  if (bookId) void router.push({ name: 'book-detail', params: { bookId } })
}
</script>

<template>
  <StatisticsCard :title="t('statistics.myReading.genres.title')" :icon="LibraryBig" :hue="180" :loading="loading && !data" :error="error && !data">
    <StatisticsEmpty
      v-if="!hasData"
      :icon="LibraryBig"
      :title="t('statistics.myReading.genres.empty.title')"
      :text="t('statistics.myReading.genres.empty.text')"
    />
    <div v-else class="@container flex min-h-0 flex-1 flex-col">
      <div class="grid flex-1 grid-cols-1 items-center gap-4 @min-[480px]:grid-cols-[minmax(0,1fr)_200px]">
        <div class="relative h-full min-h-[240px] self-stretch @min-[480px]:min-h-[250px]">
          <AppChart ref="chart" :option="option" autoresize class="absolute inset-0" @click="handleChartClick" />
          <span
            class="text-foreground pointer-events-none absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 text-[15px] font-semibold"
            aria-hidden="true"
          >
            {{ formatHours(total) }}
          </span>
        </div>
        <ul class="m-0 grid list-none gap-0.5 p-0" :aria-label="t('statistics.myReading.genres.legendLabel')">
          <li v-for="item in legend" :key="item.name">
            <button
              type="button"
              class="text-foreground hover:bg-muted focus-visible:outline-ring grid w-full cursor-pointer grid-cols-[10px_minmax(0,1fr)_auto] items-center gap-2 rounded-md border-0 bg-transparent px-1.5 py-1 text-start text-[12.5px] focus-visible:outline-2"
              @click="zoomTo(item.name)"
            >
              <i class="size-2.5 rounded-[3px]" :style="{ background: item.color }" aria-hidden="true" />
              <span class="truncate">{{ item.name }}</span>
              <span class="text-muted-foreground text-xs tabular-nums">{{ item.value }}</span>
            </button>
          </li>
        </ul>
      </div>
      <div class="text-muted-foreground mt-2.5 text-xs">{{ t('statistics.myReading.genres.hint') }}</div>
    </div>

    <template #insight>
      <template v-if="!hasData || !insight">{{ t('statistics.myReading.genres.insight.empty') }}</template>
      <i18n-t
        v-else-if="insight.lead"
        :keypath="insight.none ? 'statistics.myReading.genres.insight.leadWithNone' : 'statistics.myReading.genres.insight.lead'"
        tag="span"
        scope="global"
      >
        <template #genre
          ><b>{{ insight.lead.name }}</b></template
        >
        <template #hours>{{ insight.lead.hours }}</template>
        <template #none>{{ insight.none }}</template>
      </i18n-t>
      <template v-else>{{ t('statistics.myReading.genres.insight.noneNamed', { hours: insight.none }) }}</template>
    </template>
  </StatisticsCard>
</template>
