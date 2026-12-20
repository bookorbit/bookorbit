<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { Weight } from '@lucide/vue'
import { creditText } from '@/features/series/lib/series-place-label'
import ChartDrillDown from '../../components/ChartDrillDown.vue'
import type { ChartDrillDownTarget } from '../../lib/chart-drill-down'
import StatisticsCard from '../../shared/components/StatisticsCard.vue'
import StatisticsCover from '../../shared/components/StatisticsCover.vue'
import StatisticsEmpty from '../../shared/components/StatisticsEmpty.vue'
import StatisticsSegmented from '../../shared/components/StatisticsSegmented.vue'
import { useStatisticsColors, withAlpha } from '../../shared/composables/useStatisticsColors'
import { CHART_FONT, chartStyle, escapeHtml } from '../../shared/lib/chart-style'
import { formatShare, formatShareFloor } from '../../shared/lib/format'
import { useLibraryStatsQuery } from '../composables/useLibraryStatsQuery'
import { formatFileFormat, formatStorage } from '../lib/format'
import { bookLink, lensLink } from '../lib/links'
import StatsBar from './StatsBar.vue'
import StatsMore from './StatsMore.vue'
import StatsRow from './StatsRow.vue'

type View = 'map' | 'list'

/** Formats named on the ring; the rest share one slice. */
const RING_FORMATS = 5
const FORMAT_HUES = [0, 72, 144, 216, 288]
const LIST_BASE = 6

interface RingNode {
  name: string
  value: number
  format?: string
  bookId?: number
  itemStyle: { color: string }
  children?: RingNode[]
}

const { t } = useI18n()
const { data, loading, error } = useLibraryStatsQuery('storage')
const colors = useStatisticsColors()
const view = ref<View>('map')
const listOpen = ref(false)

const total = computed(() => data.value?.totalBytes ?? 0)
const hasData = computed(() => total.value > 0 && (data.value?.formats.length ?? 0) > 0)
const libraryIds = computed(() => data.value?.libraryIds ?? [])

const viewOptions = computed(() => [
  { value: 'map' as const, label: t('statistics.library.storage.view.map') },
  { value: 'list' as const, label: t('statistics.library.storage.view.list', { count: data.value?.biggest.length ?? 0 }) },
])

function titleOf(title: string | null): string {
  return title?.trim() || t('statistics.library.untitled')
}

/**
 * The ring's slices and, for each book slice, its index in ECharts' tree data: the tree numbers its
 * nodes depth first from a virtual root at 0.
 */
const ring = computed(() => {
  const d = data.value
  const c = colors.value
  const nodes: RingNode[] = []
  const books: Array<{ dataIndex: number; bookId: number; title: string; bytes: number }> = []
  if (!d) return { nodes, books }
  let index = 1
  d.formats.slice(0, RING_FORMATS).forEach((format, position) => {
    const color = c.hue(FORMAT_HUES[position]!)
    const label = formatFileFormat(format.format)
    const node: RingNode = { name: label, value: format.bytes, format: format.format, itemStyle: { color }, children: [] }
    index += 1
    for (const book of format.topBooks) {
      node.children!.push({ name: titleOf(book.title), value: book.bytes, bookId: book.bookId, itemStyle: { color } })
      books.push({ dataIndex: index, bookId: book.bookId, title: titleOf(book.title), bytes: book.bytes })
      index += 1
    }
    if (format.restBytes > 0) {
      node.children!.push({ name: t('statistics.library.storage.otherBooks', { format: label }), value: format.restBytes, itemStyle: { color } })
      index += 1
    }
    nodes.push(node)
  })
  const rest = d.formats.slice(RING_FORMATS).reduce((sum, format) => sum + format.bytes, 0)
  if (rest > 0)
    nodes.push({ name: t('statistics.library.storage.otherFormats'), value: rest, itemStyle: { color: withAlpha(c.mutedForeground, 0.35) } })
  if (d.otherBytes > 0)
    nodes.push({ name: t('statistics.library.storage.otherFiles'), value: d.otherBytes, itemStyle: { color: withAlpha(c.mutedForeground, 0.2) } })
  return { nodes, books }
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
        )}</b><br>${escapeHtml(t('statistics.library.storage.tip', { size: formatStorage(p.value), share: formatShareFloor(p.value, total.value) }))}`,
    },
    series: {
      type: 'sunburst',
      data: ring.value.nodes,
      radius: ['34%', '96%'],
      sort: undefined,
      nodeClick: 'rootToNode',
      itemStyle: { borderColor: c.card, borderWidth: 2, borderRadius: 3 },
      // Hover lifts only the slice under the pointer; dimming the rest flashes the whole ring.
      emphasis: { focus: 'none' },
      levels: [
        {},
        {
          r0: '34%',
          r: '66%',
          label: { rotate: 'tangential', fontSize: 10.5, fontFamily: CHART_FONT, color: '#fff', minAngle: 24, overflow: 'truncate', width: 60 },
        },
        {
          r0: '66%',
          r: '96%',
          label: { show: false },
          itemStyle: { opacity: 0.66 },
          emphasis: { label: { show: false }, itemStyle: { opacity: 1 } },
        },
      ],
    },
  }
})

const targets = computed<ChartDrillDownTarget[]>(() =>
  ring.value.books.map((book) => ({
    dataIndex: book.dataIndex,
    text: t('statistics.drillDown.entrySize', { name: book.title, size: formatStorage(book.bytes) }),
    to: bookLink(book.bookId),
  })),
)

const legend = computed(() =>
  ring.value.nodes.map((node) => ({
    name: node.name,
    color: node.itemStyle.color,
    size: formatStorage(node.value),
    share: formatShareFloor(node.value, total.value),
    to: node.format ? lensLink({ kind: 'format', format: node.format }, libraryIds.value) : null,
  })),
)

const biggest = computed(() => data.value?.biggest ?? [])
const shownBooks = computed(() => (listOpen.value ? biggest.value : biggest.value.slice(0, LIST_BASE)))
const biggestMax = computed(() => biggest.value[0]?.bytes ?? 0)
const amber = computed(() => colors.value.hue(-110))

const insight = computed(() => {
  const d = data.value
  const lead = d?.formats[0]
  if (!d || !lead) return null
  const book = d.biggest[0]
  return {
    format: formatFileFormat(lead.format),
    share: formatShare(lead.bytes, total.value),
    title: book ? titleOf(book.title) : null,
    size: book ? formatStorage(book.bytes) : '',
  }
})
</script>

<template>
  <StatisticsCard :title="t('statistics.library.storage.title')" :icon="Weight" :hue="45" :loading="loading && !data" :error="error && !data">
    <template v-if="hasData" #controls>
      <StatisticsSegmented v-model="view" :options="viewOptions" :label="t('statistics.library.storage.view.label')" />
    </template>

    <StatisticsEmpty
      v-if="!hasData"
      :icon="Weight"
      :title="t('statistics.library.storage.empty.title')"
      :text="t('statistics.library.storage.empty.text')"
    />
    <div v-else-if="view === 'map'" class="@container flex min-h-0 flex-1 flex-col">
      <div class="grid flex-1 grid-cols-[minmax(0,1fr)_190px] items-center gap-4 @max-[480px]:grid-cols-1">
        <div class="relative min-h-[250px] self-stretch @max-[480px]:min-h-[240px]">
          <div class="absolute inset-0">
            <ChartDrillDown :option="option" :targets="targets" :label="t('statistics.library.storage.linksLabel')" hit="item" />
          </div>
          <span
            class="text-foreground pointer-events-none absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 text-[15px] font-semibold whitespace-nowrap"
            aria-hidden="true"
            >{{ formatStorage(total) }}</span
          >
        </div>
        <ul class="m-0 grid list-none gap-0.5 p-0" :aria-label="t('statistics.library.storage.legendLabel')">
          <li v-for="item in legend" :key="item.name">
            <StatsRow v-if="item.to" :to="item.to" :chevron="false" class="h-7 grid-cols-[minmax(0,1fr)_auto]">
              <span class="flex min-w-0 items-center gap-[7px]"
                ><i class="size-2.5 shrink-0 rounded-[3px]" :style="{ background: item.color }" aria-hidden="true" /><span class="truncate">{{
                  item.name
                }}</span></span
              >
              <span class="text-muted-foreground text-end whitespace-nowrap tabular-nums"
                ><b class="text-foreground font-semibold">{{ item.size }}</b> · {{ item.share }}</span
              >
            </StatsRow>
            <div v-else class="text-foreground -mx-1.5 grid h-7 grid-cols-[minmax(0,1fr)_auto] items-center gap-2.5 px-1.5 text-[12.5px]">
              <span class="flex min-w-0 items-center gap-[7px]"
                ><i class="size-2.5 shrink-0 rounded-[3px]" :style="{ background: item.color }" aria-hidden="true" /><span class="truncate">{{
                  item.name
                }}</span></span
              >
              <span class="text-muted-foreground text-end whitespace-nowrap tabular-nums"
                ><b class="text-foreground font-semibold">{{ item.size }}</b> · {{ item.share }}</span
              >
            </div>
          </li>
        </ul>
      </div>
      <div class="text-muted-foreground mt-3 text-xs">{{ t('statistics.library.storage.hint') }}</div>
    </div>
    <div v-else class="@container">
      <ul class="m-0 grid list-none gap-0.5 p-0">
        <li v-for="book in shownBooks" :key="book.bookId">
          <StatsRow
            :to="bookLink(book.bookId)"
            class="h-[46px] grid-cols-[26px_minmax(0,1fr)_46px_minmax(0,110px)_62px_14px] @max-[480px]:grid-cols-[26px_minmax(0,1fr)_46px_62px_14px]"
          >
            <StatisticsCover
              :book-id="book.bookId"
              :title="book.title"
              :has-cover="book.hasCover"
              :cover-version="book.coverVersion"
              class="bg-muted h-[39px] w-[26px] rounded-[3px] text-xs shadow-[0_0_0_1px_color-mix(in_oklab,var(--foreground)_8%,transparent)]"
            />
            <span class="min-w-0">
              <span class="block truncate leading-[17px]">{{ titleOf(book.title) }}</span>
              <span class="text-muted-foreground block truncate text-xs leading-4">{{
                creditText(t, book) || t('statistics.library.unknownAuthor')
              }}</span>
            </span>
            <span
              class="bg-muted text-muted-foreground inline-flex h-[18px] items-center justify-center rounded-[5px] px-1.5 text-[10.5px] font-semibold tracking-[0.02em]"
              >{{ formatFileFormat(book.format) }}</span
            >
            <StatsBar :value="book.bytes" :max="biggestMax" :color="amber" class="@max-[480px]:hidden" />
            <span class="text-end whitespace-nowrap tabular-nums"
              ><b class="text-foreground font-semibold">{{ formatStorage(book.bytes) }}</b></span
            >
          </StatsRow>
        </li>
      </ul>
      <StatsMore
        v-if="biggest.length > LIST_BASE"
        v-model="listOpen"
        :label="t('statistics.library.showAll', { count: biggest.length })"
        :less-label="t('statistics.library.showFewer')"
      />
    </div>

    <template #insight>
      <template v-if="!hasData || !insight">{{ t('statistics.library.storage.insight.empty') }}</template>
      <i18n-t v-else-if="insight.title" keypath="statistics.library.storage.insight.lead" tag="span" scope="global">
        <template #format
          ><b>{{ insight.format }}</b></template
        >
        <template #share>{{ insight.share }}</template>
        <template #title
          ><b>{{ insight.title }}</b></template
        >
        <template #size>{{ insight.size }}</template>
      </i18n-t>
      <i18n-t v-else keypath="statistics.library.storage.insight.leadOnly" tag="span" scope="global">
        <template #format
          ><b>{{ insight.format }}</b></template
        >
        <template #share>{{ insight.share }}</template>
      </i18n-t>
    </template>
  </StatisticsCard>
</template>
