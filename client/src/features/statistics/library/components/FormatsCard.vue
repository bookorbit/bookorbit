<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { breakpointsTailwind, useBreakpoints } from '@vueuse/core'
import { FileType } from '@lucide/vue'
import ChartDrillDown from '../../components/ChartDrillDown.vue'
import type { ChartDrillDownTarget } from '../../lib/chart-drill-down'
import StatisticsCard from '../../shared/components/StatisticsCard.vue'
import StatisticsEmpty from '../../shared/components/StatisticsEmpty.vue'
import { useStatisticsColors } from '../../shared/composables/useStatisticsColors'
import { CHART_FONT, chartStyle, escapeHtml } from '../../shared/lib/chart-style'
import { formatCount, formatShare } from '../../shared/lib/format'
import { useLibraryStatsQuery } from '../composables/useLibraryStatsQuery'
import { formatFileFormat, formatStorage } from '../lib/format'
import { lensLink, libraryLink } from '../lib/links'
import { richText } from '../lib/chart-text'

const { t } = useI18n()
const { data, loading, error } = useLibraryStatsQuery('formats')
const colors = useStatisticsColors()
const isPhone = useBreakpoints(breakpointsTailwind).smaller('md')

const total = computed(() => data.value?.totalBooks ?? 0)
const hasData = computed(() => total.value > 0 && (data.value?.links.length ?? 0) > 0)
const libraryIds = computed(() => data.value?.libraryIds ?? [])

/** Libraries and formats joined by at least one band, libraries first: their positions are the sankey's node indexes. */
const graph = computed(() => {
  const d = data.value
  if (!d) return { libraries: [], formats: [], links: [] }
  const libraries = d.libraries.filter((library) => d.links.some((link) => link.libraryId === library.libraryId))
  const listed = new Set(libraries.map((library) => library.libraryId))
  const links = d.links.filter((link) => listed.has(link.libraryId))
  const formats = d.formats.filter((format) => links.some((link) => link.format === format.format))
  return { libraries, formats, links }
})

const insight = computed(() => {
  const d = data.value
  if (!d || d.formats.length === 0) return null
  const lead = d.formats[0]!
  const biggest = [...d.formats].sort((a, b) => b.bytes - a.bytes)[0]!
  const bytes = d.formats.reduce((sum, format) => sum + format.bytes, 0)
  return {
    lead: formatFileFormat(lead.format),
    share: formatShare(lead.books, total.value),
    biggest: formatFileFormat(biggest.format),
    storage: formatShare(biggest.bytes, bytes),
    single: d.formats.length === 1,
  }
})

const libraryName = (libraryId: number) => graph.value.libraries.find((library) => library.libraryId === libraryId)?.name ?? ''

const option = computed(() => {
  const c = colors.value
  const { tooltip } = chartStyle(c)
  const { libraries, formats, links } = graph.value
  const phone = isPhone.value
  const books = (count: number) => escapeHtml(t('statistics.library.books', { count }))
  return {
    tooltip: {
      ...tooltip,
      formatter: (p: { dataType?: string; data: { tip?: string; libraryId?: number; format?: string; value?: number } }) => {
        if (p.dataType === 'edge') {
          const head = t('statistics.library.formats.edgeTip', {
            library: `<b>${escapeHtml(libraryName(p.data.libraryId ?? 0))}</b>`,
            format: `<b>${escapeHtml(formatFileFormat(p.data.format))}</b>`,
          })
          return `${head}<br>${books(p.data.value ?? 0)}`
        }
        return p.data.tip ?? ''
      },
    },
    series: {
      type: 'sankey',
      left: 96,
      right: phone ? 76 : 142,
      top: 8,
      bottom: 8,
      nodeWidth: 10,
      nodeGap: 14,
      draggable: false,
      layoutIterations: 0,
      cursor: 'pointer',
      data: [
        ...libraries.map((library) => ({
          name: `lib:${library.libraryId}`,
          text: `{n|${richText(library.name)}} {v|${formatCount(library.books)}}`,
          tip: `<b>${escapeHtml(library.name)}</b><br>${books(library.books)}`,
          depth: 0,
          itemStyle: { color: c.second },
        })),
        ...formats.map((format) => ({
          name: `fmt:${format.format}`,
          text: phone
            ? `{n|${richText(formatFileFormat(format.format))}} {v|${formatCount(format.books)}}`
            : `{n|${richText(formatFileFormat(format.format))}} {v|${formatCount(format.books)} · ${formatStorage(format.bytes)}}`,
          tip: `<b>${escapeHtml(formatFileFormat(format.format))}</b><br>${books(format.books)} · ${escapeHtml(formatStorage(format.bytes))}`,
          depth: 1,
          itemStyle: { color: c.accent },
        })),
      ],
      links: links.map((link) => ({
        source: `lib:${link.libraryId}`,
        target: `fmt:${link.format}`,
        value: link.books,
        libraryId: link.libraryId,
        format: link.format,
      })),
      label: {
        formatter: (p: { data: { text: string } }) => p.data.text,
        rich: {
          n: { color: c.foreground, fontSize: 12, fontFamily: CHART_FONT, fontWeight: 500 },
          v: { color: c.mutedForeground, fontSize: 11.5, fontFamily: CHART_FONT },
        },
      },
      levels: [
        { depth: 0, label: { position: 'left', width: 90, overflow: 'truncate' } },
        { depth: 1, label: { position: 'right', width: phone ? 70 : 136, overflow: 'truncate' } },
      ],
      lineStyle: { color: 'gradient', opacity: 0.3, curveness: 0.5 },
      emphasis: { focus: 'adjacency', lineStyle: { opacity: 0.6 } },
    },
  }
})

const targets = computed<ChartDrillDownTarget[]>(() => {
  const { libraries, formats, links } = graph.value
  return [
    ...libraries.map((library, index) => ({
      dataIndex: index,
      dataType: 'node' as const,
      text: t('statistics.library.formats.libraryEntry', { library: library.name, count: library.books }),
      to: libraryLink(library.libraryId),
    })),
    ...formats.map((format, index) => ({
      dataIndex: libraries.length + index,
      dataType: 'node' as const,
      text: t('statistics.drillDown.entryBooks', { name: formatFileFormat(format.format), count: format.books }),
      to: lensLink({ kind: 'format', format: format.format }, libraryIds.value),
    })),
    ...links.map((link, index) => ({
      dataIndex: index,
      dataType: 'edge' as const,
      text: t('statistics.library.formats.edgeEntry', {
        library: libraryName(link.libraryId),
        format: formatFileFormat(link.format),
        count: link.books,
      }),
      to: lensLink({ kind: 'format', format: link.format }, [link.libraryId]),
    })),
  ]
})

const minHeight = computed(() => {
  const rows = Math.max(graph.value.libraries.length, graph.value.formats.length)
  return Math.max(isPhone.value ? 320 : 300, rows * 24 + 16)
})
</script>

<template>
  <StatisticsCard
    :title="t('statistics.library.formats.title')"
    :icon="FileType"
    :hue="215"
    :loading="loading && !data"
    :error="error && !data"
    :skeleton-height="300"
  >
    <StatisticsEmpty
      v-if="!hasData"
      :icon="FileType"
      :title="t('statistics.library.formats.empty.title')"
      :text="t('statistics.library.formats.empty.text')"
    />
    <template v-else>
      <div class="relative flex-1" :style="{ minHeight: `${minHeight}px` }">
        <div class="absolute inset-0">
          <ChartDrillDown :option="option" :targets="targets" :label="t('statistics.library.formats.linksLabel')" hit="item" />
        </div>
      </div>
      <div class="text-muted-foreground mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 text-xs">
        <span>{{ t('statistics.library.formats.hint') }}</span>
        <span v-if="data && data.moreLibraries > 0">{{ t('statistics.library.moreLibraries', { count: data.moreLibraries }) }}</span>
      </div>
    </template>

    <template #insight>
      <template v-if="!hasData || !insight">{{ t('statistics.library.formats.insight.empty') }}</template>
      <i18n-t v-else-if="insight.single" keypath="statistics.library.formats.insight.single" tag="span" scope="global">
        <template #format
          ><b>{{ insight.lead }}</b></template
        >
      </i18n-t>
      <i18n-t v-else keypath="statistics.library.formats.insight.lead" tag="span" scope="global">
        <template #format
          ><b>{{ insight.lead }}</b></template
        >
        <template #share>{{ insight.share }}</template>
        <template #biggest
          ><b>{{ insight.biggest }}</b></template
        >
        <template #storage>{{ insight.storage }}</template>
      </i18n-t>
    </template>
  </StatisticsCard>
</template>
