<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { BookCheck } from '@lucide/vue'
import type { LibraryStatsReadCounts, ReadSoFarGroup } from '@bookorbit/types'
import StatisticsCard from '../../shared/components/StatisticsCard.vue'
import StatisticsEmpty from '../../shared/components/StatisticsEmpty.vue'
import { useHoverTip } from '../../shared/composables/useHoverTip'
import { useStatisticsColors, withAlpha } from '../../shared/composables/useStatisticsColors'
import { formatCount, formatShareFloor } from '../../shared/lib/format'
import { useLibraryStatsQuery } from '../composables/useLibraryStatsQuery'
import { lensLink } from '../lib/links'
import { waffleCells } from '../lib/waffle'
import StatsRow from './StatsRow.vue'

type CountKey = Exclude<keyof LibraryStatsReadCounts, 'total'>

const GROUPS: Array<{ group: ReadSoFarGroup; key: CountKey }> = [
  { group: 'finished', key: 'finished' },
  { group: 'reading', key: 'reading' },
  { group: 'paused', key: 'paused' },
  { group: 'not-started', key: 'notStarted' },
]
const RADIUS = 25
const CIRCUMFERENCE = 2 * Math.PI * RADIUS

const { t } = useI18n()
const { data, loading, error } = useLibraryStatsQuery('read')
const colors = useStatisticsColors()
const tip = useHoverTip()

const total = computed(() => data.value?.counts.total ?? 0)
const hasData = computed(() => total.value > 0)
const libraryIds = computed(() => data.value?.libraryIds ?? [])

const groups = computed(() => {
  const c = colors.value
  const fills: Record<ReadSoFarGroup, string> = {
    finished: c.accent,
    reading: c.second,
    paused: c.hue(-110),
    'not-started': withAlpha(c.mutedForeground, 0.4),
  }
  const labels: Record<ReadSoFarGroup, string> = {
    finished: t('statistics.library.read.groups.finished'),
    reading: t('statistics.library.read.groups.reading'),
    paused: t('statistics.library.read.groups.paused'),
    'not-started': t('statistics.library.read.groups.notStarted'),
  }
  const counts = data.value?.counts
  return GROUPS.map(({ group, key }) => ({
    group,
    key,
    label: labels[group],
    color: fills[group],
    count: counts?.[key] ?? 0,
    to: lensLink({ kind: 'read', group }, libraryIds.value),
  }))
})

const squares = computed(() => {
  const cells = waffleCells(groups.value.map((group) => group.count))
  return groups.value.flatMap((group, index) => Array.from({ length: cells[index] ?? 0 }, () => group))
})

function arcs(counts: LibraryStatsReadCounts) {
  let offset = 0
  return groups.value.flatMap((group) => {
    const length = counts.total > 0 ? (counts[group.key] / counts.total) * CIRCUMFERENCE : 0
    const arc = {
      key: group.group,
      color: group.color,
      dash: `${length.toFixed(2)} ${(CIRCUMFERENCE - length).toFixed(2)}`,
      offset: (-offset).toFixed(2),
    }
    offset += length
    return length > 0 ? [arc] : []
  })
}

const libraries = computed(() =>
  (data.value?.libraries ?? []).map((library) => ({
    ...library,
    arcs: arcs(library),
    share: formatShareFloor(library.finished, library.total),
    to: lensLink({ kind: 'read', group: 'finished' }, [library.libraryId]),
  })),
)

function showGroup(event: MouseEvent, label: string, count: number) {
  tip.show(event, { title: label, lines: [{ text: t('statistics.library.books', { count }), detail: formatShareFloor(count, total.value) }] })
}

function showLibrary(event: MouseEvent, name: string, counts: LibraryStatsReadCounts) {
  tip.show(event, {
    title: name,
    lines: groups.value.map((group) => ({ text: group.label, detail: formatCount(counts[group.key]), swatch: group.color })),
  })
}

function moveTip(event: MouseEvent) {
  tip.move(event)
}

function hideTip() {
  tip.hide()
}
</script>

<template>
  <StatisticsCard :title="t('statistics.library.read.title')" :icon="BookCheck" :hue="0" :loading="loading && !data" :error="error && !data">
    <StatisticsEmpty
      v-if="!hasData"
      :icon="BookCheck"
      :title="t('statistics.library.read.empty.title')"
      :text="t('statistics.library.read.empty.text')"
    />
    <div v-else-if="data" class="grid grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)] items-start gap-8 max-md:grid-cols-1 max-md:gap-[18px]">
      <div class="min-w-0">
        <div class="grid grid-cols-[repeat(20,minmax(0,1fr))] gap-[3px]" aria-hidden="true">
          <i
            v-for="(square, index) in squares"
            :key="index"
            class="block aspect-square rounded-[3px]"
            :style="{ background: square.color }"
            @mouseenter="showGroup($event, square.label, square.count)"
            @mousemove="moveTip"
            @mouseleave="hideTip"
          />
        </div>
        <div class="text-muted-foreground mt-2 text-xs">{{ t('statistics.library.read.squareHint') }}</div>
        <ul class="m-0 mt-3 grid list-none gap-0.5 p-0">
          <li v-for="group in groups" :key="group.group">
            <StatsRow :to="group.to" class="grid-cols-[minmax(0,1fr)_auto_14px]">
              <span class="flex min-w-0 items-center gap-[7px]"
                ><i class="size-2.5 shrink-0 rounded-[3px]" :style="{ background: group.color }" aria-hidden="true" /><span class="truncate">{{
                  group.label
                }}</span></span
              >
              <span class="text-muted-foreground text-end whitespace-nowrap tabular-nums"
                ><b class="text-foreground font-semibold">{{ formatCount(group.count) }}</b> · {{ formatShareFloor(group.count, total) }}</span
              >
            </StatsRow>
          </li>
        </ul>
      </div>
      <div class="min-w-0">
        <h4 class="text-muted-foreground m-0 mb-2 flex min-h-6 items-center text-xs font-semibold">{{ t('statistics.library.read.byLibrary') }}</h4>
        <ul class="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(96px,1fr))] gap-x-2.5 gap-y-3.5 p-0">
          <li v-for="library in libraries" :key="library.libraryId" class="min-w-0">
            <RouterLink
              :to="library.to"
              :aria-label="t('statistics.library.read.ringLabel', { library: library.name, count: library.finished, total: library.total })"
              class="group focus-visible:outline-ring grid justify-items-center gap-0.5 rounded-md p-1 text-center no-underline focus-visible:outline-2"
              @mouseenter="showLibrary($event, library.name, library)"
              @mousemove="moveTip"
              @mouseleave="hideTip"
            >
              <svg viewBox="0 0 64 64" width="72" height="72" aria-hidden="true">
                <circle cx="32" cy="32" :r="RADIUS" fill="none" stroke="var(--muted)" stroke-width="8" />
                <circle
                  v-for="arc in library.arcs"
                  :key="arc.key"
                  cx="32"
                  cy="32"
                  :r="RADIUS"
                  fill="none"
                  :stroke="arc.color"
                  stroke-width="8"
                  :stroke-dasharray="arc.dash"
                  :stroke-dashoffset="arc.offset"
                  transform="rotate(-90 32 32)"
                />
                <text x="32" y="36" text-anchor="middle" class="fill-foreground text-[13px] font-[650] tabular-nums">{{ library.share }}</text>
              </svg>
              <b class="text-foreground group-hover:text-primary max-w-full truncate text-[12.5px] font-medium">{{ library.name }}</b>
              <span class="text-muted-foreground text-xs tabular-nums">{{
                t('statistics.library.read.ringCount', { count: formatCount(library.finished), total: formatCount(library.total) })
              }}</span>
            </RouterLink>
          </li>
        </ul>
        <p v-if="data.moreLibraries > 0" class="text-muted-foreground m-0 mt-3 text-xs">
          {{ t('statistics.library.moreLibraries', { count: data.moreLibraries }) }}
        </p>
      </div>
    </div>

    <template #insight>
      <template v-if="!hasData || !data">{{ t('statistics.library.read.insight.empty') }}</template>
      <i18n-t
        v-else
        :keypath="data.counts.notStarted > 0 ? 'statistics.library.read.insight.lead' : 'statistics.library.read.insight.leadAllStarted'"
        tag="span"
        scope="global"
      >
        <template #finished
          ><b>{{ t('statistics.library.read.finishedOf', { count: data.counts.finished, total: data.counts.total }) }}</b></template
        >
        <template #share>{{ formatShareFloor(data.counts.finished, data.counts.total) }}</template>
        <template #rest>{{ t('statistics.library.read.notStarted', { count: data.counts.notStarted }) }}</template>
      </i18n-t>
    </template>
  </StatisticsCard>
</template>
