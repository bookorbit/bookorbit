<script setup lang="ts">
import { computed, ref, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { breakpointsTailwind, useBreakpoints, useElementSize } from '@vueuse/core'
import { Tags } from '@lucide/vue'
import { LIBRARY_STATS_LIMITS } from '@bookorbit/types'
import ChartDrillDown from '../../components/ChartDrillDown.vue'
import type { ChartDrillDownTarget } from '../../lib/chart-drill-down'
import StatisticsCard from '../../shared/components/StatisticsCard.vue'
import StatisticsEmpty from '../../shared/components/StatisticsEmpty.vue'
import StatisticsSegmented from '../../shared/components/StatisticsSegmented.vue'
import { useStatisticsColors, withAlpha } from '../../shared/composables/useStatisticsColors'
import { CHART_FONT, chartStyle, escapeHtml } from '../../shared/lib/chart-style'
import { formatCount, formatShareFloor } from '../../shared/lib/format'
import { useLibraryStatsQuery } from '../composables/useLibraryStatsQuery'
import { textOn } from '../lib/color'
import { genreLink, genresLink, lensLink } from '../lib/links'
import StatsLink from './StatsLink.vue'

type View = 'together' | 'sizes'

const GENRE_HUES = [0, 72, 144, 216, 288, 36, 108, 180, 252, 324]
/** Ribbons drawn on the chord: the strongest pairs only, so the wheel stays readable. */
const CHORD_LINKS = 22
/** Share of the box height the wheel may take, and the ring's inner edge as a share of its outer edge. */
const CHORD_HEIGHT = 0.73
const CHORD_RING = 0.9

const { t } = useI18n()
const { data, loading, error } = useLibraryStatsQuery('genres')
const colors = useStatisticsColors()
const isPhone = useBreakpoints(breakpointsTailwind).smaller('md')
const chosen = ref<View>('together')
const chartBox = useTemplateRef<HTMLElement>('chartBox')
const box = useElementSize(chartBox)

const libraryIds = computed(() => data.value?.libraryIds ?? [])
const hasData = computed(() => (data.value?.genres.length ?? 0) > 0)
const wheel = computed(() => data.value?.genres.slice(0, LIBRARY_STATS_LIMITS.genreLinkGenres) ?? [])
const pairs = computed(() => {
  const ids = new Set(wheel.value.map((genre) => genre.id))
  return (data.value?.links ?? []).filter((link) => ids.has(link.genreIds[0]) && ids.has(link.genreIds[1])).slice(0, CHORD_LINKS)
})
const canPair = computed(() => pairs.value.length > 0)
const view = computed<View>(() => (canPair.value ? chosen.value : 'sizes'))
const tiles = computed(() => data.value?.genres.slice(0, isPhone.value ? 6 : 10) ?? [])

const viewOptions = computed(() => [
  { value: 'together' as const, label: t('statistics.library.genres.view.together') },
  { value: 'sizes' as const, label: t('statistics.library.genres.view.sizes') },
])

const nameOf = (id: number) => data.value?.genres.find((genre) => genre.id === id)?.name ?? ''

const chordOption = computed(() => {
  const c = colors.value
  const { tooltip } = chartStyle(c)
  const width = box.width.value
  const height = box.height.value
  // Names sit outside the wheel, so the wheel leaves them room on both sides and longer ones are cut short.
  const labelRoom = Math.min(120, Math.max(76, width * 0.28))
  const outer = width > 0 && height > 0 ? Math.max(48, Math.min((height / 2) * CHORD_HEIGHT, width / 2 - labelRoom)) : null
  return {
    tooltip: {
      ...tooltip,
      formatter: (p: { dataType?: string; data: { label?: string; books?: number; pair?: [number, number]; value?: number } }) => {
        if (p.dataType === 'edge') {
          const [a, b] = p.data.pair ?? [0, 0]
          return `<b>${escapeHtml(nameOf(a))} + ${escapeHtml(nameOf(b))}</b><br>${escapeHtml(t('statistics.library.genres.pairTip', { count: p.data.value ?? 0 }))}`
        }
        return `<b>${escapeHtml(p.data.label)}</b><br>${escapeHtml(t('statistics.library.books', { count: p.data.books ?? 0 }))}`
      },
    },
    series: {
      type: 'chord',
      center: ['50%', '50%'],
      radius: outer === null ? ['66%', '73%'] : [outer * CHORD_RING, outer],
      padAngle: 3,
      startAngle: 90,
      cursor: 'pointer',
      data: wheel.value.map((genre, index) => ({
        name: `g:${genre.id}`,
        label: genre.name,
        books: genre.books,
        itemStyle: { color: c.hue(GENRE_HUES[index % GENRE_HUES.length]!) },
      })),
      links: pairs.value.map((link) => ({
        source: `g:${link.genreIds[0]}`,
        target: `g:${link.genreIds[1]}`,
        value: link.books,
        pair: link.genreIds,
      })),
      label: {
        show: true,
        position: 'outside',
        distance: 6,
        color: c.foreground,
        fontSize: 11,
        fontFamily: CHART_FONT,
        width: labelRoom - 12,
        overflow: 'truncate',
        formatter: (p: { data: { label: string } }) => p.data.label,
      },
      labelLayout: { hideOverlap: true },
      itemStyle: { borderRadius: 3 },
      lineStyle: { color: 'gradient', opacity: 0.32 },
      emphasis: { focus: 'adjacency', lineStyle: { opacity: 0.75 } },
    },
  }
})

const treemapOption = computed(() => {
  const c = colors.value
  const { tooltip } = chartStyle(c)
  const list = tiles.value
  const total = data.value?.totalBooks ?? 0
  return {
    tooltip: {
      ...tooltip,
      formatter: (p: { name: string; value: number }) =>
        `<b>${escapeHtml(p.name)}</b><br>${escapeHtml(t('statistics.library.genres.sizeTip', { count: p.value, share: formatShareFloor(p.value, total) }))}`,
    },
    series: {
      type: 'treemap',
      roam: false,
      nodeClick: false,
      breadcrumb: { show: false },
      left: 0,
      right: 0,
      top: 0,
      bottom: 0,
      cursor: 'pointer',
      data: list.map((genre, index) => {
        const alpha = list.length > 1 ? 0.95 - (index / (list.length - 1)) * 0.6 : 0.95
        return {
          name: genre.name,
          value: genre.books,
          itemStyle: { color: withAlpha(c.accent, Number(alpha.toFixed(2))) },
          label: { color: textOn(c.accent, alpha, c.card, c.foreground, c.card) },
        }
      }),
      itemStyle: { borderColor: c.card, borderWidth: 2, gapWidth: 2, borderRadius: 4 },
      label: {
        fontSize: 12,
        fontFamily: CHART_FONT,
        fontWeight: 500,
        overflow: 'break',
        lineHeight: 16,
        formatter: (p: { name: string; value: number }) => `${p.name}\n${formatCount(p.value)}`,
      },
      upperLabel: { show: false },
      emphasis: { itemStyle: { borderColor: c.foreground } },
    },
  }
})

const chordTargets = computed<ChartDrillDownTarget[]>(() =>
  wheel.value.map((genre, index) => ({
    dataIndex: index,
    dataType: 'node' as const,
    text: t('statistics.drillDown.entryBooks', { name: genre.name, count: genre.books }),
    to: genreLink(genre.id, libraryIds.value),
  })),
)

// The treemap numbers its virtual root 0, so the tiles start at 1.
const treemapTargets = computed<ChartDrillDownTarget[]>(() =>
  tiles.value.map((genre, index) => ({
    dataIndex: index + 1,
    text: t('statistics.drillDown.entryBooks', { name: genre.name, count: genre.books }),
    to: genreLink(genre.id, libraryIds.value),
  })),
)

const noGenreLink = computed(() => lensLink({ kind: 'genre', genreId: null }, libraryIds.value))
const allLink = computed(() => genresLink(libraryIds.value))
const lead = computed(() => data.value?.genres[0] ?? null)
</script>

<template>
  <StatisticsCard
    :title="t('statistics.library.genres.title')"
    :icon="Tags"
    :hue="180"
    :loading="loading && !data"
    :error="error && !data"
    :skeleton-height="310"
  >
    <template v-if="hasData && canPair" #controls>
      <StatisticsSegmented v-model="chosen" :options="viewOptions" :label="t('statistics.library.genres.view.label')" />
    </template>

    <StatisticsEmpty
      v-if="!hasData"
      :icon="Tags"
      :title="t('statistics.library.genres.empty.title')"
      :text="t('statistics.library.genres.empty.text')"
    />
    <template v-else-if="data">
      <div ref="chartBox" class="relative min-h-[310px] flex-1 max-md:min-h-[260px]">
        <div class="absolute inset-0">
          <ChartDrillDown
            v-if="view === 'together'"
            key="together"
            :option="chordOption"
            :targets="chordTargets"
            :label="t('statistics.library.genres.linksLabel')"
            hit="item"
          />
          <ChartDrillDown
            v-else
            key="sizes"
            :option="treemapOption"
            :targets="treemapTargets"
            :label="t('statistics.library.genres.linksLabel')"
            hit="item"
          />
        </div>
      </div>
      <div class="text-muted-foreground mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 text-xs">
        <span>{{ view === 'together' ? t('statistics.library.genres.hintTogether') : t('statistics.library.genres.hintSizes') }}</span>
        <StatsLink :to="allLink">{{ t('statistics.library.genres.all', { count: data.genreTotal }) }}</StatsLink>
      </div>
    </template>

    <template #insight>
      <template v-if="!hasData || !lead">{{ t('statistics.library.genres.insight.empty') }}</template>
      <i18n-t
        v-else
        :keypath="data && data.noGenreCount > 0 ? 'statistics.library.genres.insight.leadWithNone' : 'statistics.library.genres.insight.lead'"
        tag="span"
        scope="global"
      >
        <template #genre
          ><b>{{ lead.name }}</b></template
        >
        <template #books>{{ t('statistics.library.books', { count: lead.books }) }}</template>
        <template #none
          ><StatsLink :to="noGenreLink" inline>{{ t('statistics.library.genres.noGenre', { count: data?.noGenreCount ?? 0 }) }}</StatsLink></template
        >
      </i18n-t>
    </template>
  </StatisticsCard>
</template>
