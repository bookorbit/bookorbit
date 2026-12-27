<script setup lang="ts">
import { computed, ref, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { breakpointsTailwind, useBreakpoints, useElementSize } from '@vueuse/core'
import { Layers } from '@lucide/vue'
import type { LibraryStatsSeriesSlot, SeriesVolumeStatus } from '@bookorbit/types'
import IcuCountText from '@/components/IcuCountText.vue'
import { formatNumber } from '@/i18n/formatters'
import StatisticsCard from '../../shared/components/StatisticsCard.vue'
import StatisticsEmpty from '../../shared/components/StatisticsEmpty.vue'
import { useHoverTip } from '../../shared/composables/useHoverTip'
import { formatCount } from '../../shared/lib/format'
import { useLibraryStatsQuery } from '../composables/useLibraryStatsQuery'
import { formatSignedCount } from '../lib/format'
import { seriesGapsLink, seriesLink } from '../lib/links'
import { seriesDots } from '../lib/series-dots'
import StatsLink from './StatsLink.vue'
import StatsMore from './StatsMore.vue'
import StatsRow from './StatsRow.vue'

const LIST_BASE = 10
/** Below this width a row drops its counts and keeps the dots, as on a phone. Matches the `@max-[520px]` rows. */
const NARROW = 520
/** Room the name, counts, chevron, gaps and the "+N" take beside the dots on a wide row. */
const WIDE_FIXED = 372
const DOT_STEP = 14
const STATUSES: SeriesVolumeStatus[] = ['read', 'reading', 'unread', 'missing']
const DOT_CLASS: Record<SeriesVolumeStatus, string> = {
  read: 'bg-primary',
  reading: 'bg-[oklch(from_var(--primary)_l_c_calc(h_+_120))]',
  unread: 'bg-[color-mix(in_oklab,var(--muted-foreground)_50%,transparent)]',
  missing: 'shadow-[inset_0_0_0_1.5px_var(--warning)]',
}

const { t } = useI18n()
const { data, loading, error } = useLibraryStatsQuery('series')
const isPhone = useBreakpoints(breakpointsTailwind).smaller('md')
const tip = useHoverTip()
const open = ref(false)

const libraryIds = computed(() => data.value?.libraryIds ?? [])
const hasData = computed(() => (data.value?.series.length ?? 0) > 0)
const listBox = useTemplateRef<HTMLElement>('listBox')
const { width } = useElementSize(listBox)
const cap = computed(() => {
  if (width.value === 0) return isPhone.value ? 8 : 14
  if (width.value < NARROW) return 8
  return Math.min(14, Math.max(8, Math.floor((width.value - WIDE_FIXED) / DOT_STEP)))
})

const statusLabels = computed<Record<SeriesVolumeStatus, string>>(() => ({
  read: t('statistics.library.series.status.read'),
  reading: t('statistics.library.series.status.reading'),
  unread: t('statistics.library.series.status.unread'),
  missing: t('statistics.library.series.status.missing'),
}))

const rows = computed(() => {
  const list = data.value?.series ?? []
  return (open.value ? list : list.slice(0, LIST_BASE)).map((series) => ({
    ...series,
    ...seriesDots(series.ladder, cap.value),
    to: seriesLink(series.id, libraryIds.value),
  }))
})

const gapsLink = computed(() => seriesGapsLink(libraryIds.value))

function dotTitle(slot: LibraryStatsSeriesSlot): string {
  const status = statusLabels.value[slot.status]
  const index = slot.index === null ? slot.seriesIndex : formatNumber(slot.index)
  return index === undefined ? status : t('statistics.library.series.dotTip', { index, status })
}

function showDot(event: MouseEvent, series: string, slot: LibraryStatsSeriesSlot) {
  tip.show(event, { title: series, lines: [{ text: dotTitle(slot) }] })
}

function moveTip(event: MouseEvent) {
  tip.move(event)
}

function hideTip() {
  tip.hide()
}
</script>

<template>
  <StatisticsCard :title="t('statistics.library.series.title')" :icon="Layers" :hue="300" :loading="loading && !data" :error="error && !data">
    <StatisticsEmpty
      v-if="!hasData"
      :icon="Layers"
      :title="t('statistics.library.series.empty.title')"
      :text="t('statistics.library.series.empty.text')"
    />
    <div v-else-if="data" ref="listBox" class="@container">
      <ol class="m-0 grid list-none gap-0.5 p-0">
        <li v-for="(series, index) in rows" :key="series.id">
          <StatsRow :to="series.to" class="grid-cols-[minmax(0,170px)_minmax(0,1fr)_132px_14px] @max-[520px]:grid-cols-[minmax(0,1fr)_auto_14px]">
            <span class="flex min-w-0 items-center gap-[7px] whitespace-nowrap">
              <span class="text-muted-foreground w-[18px] shrink-0 text-[11.5px] tabular-nums">{{ formatCount(index + 1) }}</span>
              <span class="truncate">{{ series.name }}</span>
            </span>
            <span class="flex min-w-0 items-center gap-1 overflow-hidden" aria-hidden="true">
              <i
                v-for="(slot, position) in series.dots"
                :key="position"
                class="inline-block size-2.5 shrink-0 rounded-full"
                :class="DOT_CLASS[slot.status]"
                @mouseenter="showDot($event, series.name, slot)"
                @mousemove="moveTip"
                @mouseleave="hideTip"
              />
              <em v-if="series.more > 0" class="text-muted-foreground ms-0.5 text-[11.5px] not-italic tabular-nums">{{
                formatSignedCount(series.more)
              }}</em>
            </span>
            <span class="text-muted-foreground text-end whitespace-nowrap tabular-nums @max-[520px]:hidden">
              <IcuCountText keypath="statistics.library.series.owned" :count="series.books"
                ><template #count="{ value }"
                  ><b class="text-foreground font-semibold">{{ value }}</b></template
                ></IcuCountText
              ><template v-if="series.missingCount > 0">
                · <b class="text-foreground font-semibold">{{ t('statistics.library.series.missing', { count: series.missingCount }) }}</b></template
              >
            </span>
          </StatsRow>
        </li>
      </ol>
      <StatsMore
        v-if="data.series.length > LIST_BASE"
        v-model="open"
        :label="t('statistics.library.showTop', { count: data.series.length })"
        :less-label="t('statistics.library.showFewer')"
      />
      <div class="text-foreground mt-3 flex flex-wrap gap-x-3.5 gap-y-1 text-xs">
        <span v-for="status in STATUSES" :key="status" class="inline-flex items-center gap-1.5"
          ><i class="inline-block size-2.5 rounded-full" :class="DOT_CLASS[status]" aria-hidden="true" />{{ statusLabels[status] }}</span
        >
      </div>
    </div>

    <template #insight>
      <template v-if="!hasData || !data">{{ t('statistics.library.series.insight.empty') }}</template>
      <template v-else-if="data.withGaps === 0">{{ t('statistics.library.series.insight.noGaps', { total: data.total }) }}</template>
      <i18n-t v-else keypath="statistics.library.series.insight.gaps" tag="span" scope="global">
        <template #gaps
          ><b>{{ t('statistics.library.series.gapCount', { count: formatCount(data.withGaps), total: formatCount(data.total) }) }}</b></template
        >
        <template #link
          ><StatsLink :to="gapsLink" inline>{{ t('statistics.library.series.seeGaps') }}</StatsLink></template
        >
      </i18n-t>
    </template>
  </StatisticsCard>
</template>
