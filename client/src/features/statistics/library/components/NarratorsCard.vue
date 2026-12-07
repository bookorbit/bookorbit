<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { Headphones } from '@lucide/vue'
import StatisticsCard from '../../shared/components/StatisticsCard.vue'
import StatisticsEmpty from '../../shared/components/StatisticsEmpty.vue'
import { useStatisticsColors } from '../../shared/composables/useStatisticsColors'
import { formatCount, formatHours } from '../../shared/lib/format'
import { useLibraryStatsQuery } from '../composables/useLibraryStatsQuery'
import { formatListening } from '../lib/format'
import { bookLink, lensLink } from '../lib/links'
import StatsBar from './StatsBar.vue'
import StatsLink from './StatsLink.vue'
import StatsRow from './StatsRow.vue'

const SHOWN = 5

const { t } = useI18n()
const { data, loading, error } = useLibraryStatsQuery('narrators')
const colors = useStatisticsColors()

const libraryIds = computed(() => data.value?.libraryIds ?? [])
const hasData = computed(() => (data.value?.audiobookCount ?? 0) > 0)
const narrators = computed(() =>
  (data.value?.narrators ?? []).slice(0, SHOWN).map((narrator) => ({
    ...narrator,
    to: lensLink({ kind: 'narrator', narratorId: narrator.id }, libraryIds.value),
  })),
)
const max = computed(() => Math.max(0, ...narrators.value.map((narrator) => narrator.seconds)))
const allAudiobooksLink = computed(() => lensLink({ kind: 'hours', range: { low: 0, high: null } }, libraryIds.value))
const noneLink = computed(() => lensLink({ kind: 'narrator', narratorId: null }, libraryIds.value))
const longest = computed(() => data.value?.longest ?? null)
const longestTitle = computed(() => longest.value?.title?.trim() || t('statistics.library.untitled'))

const FIGURE =
  'border-border min-w-0 rounded-[calc(var(--radius)-2px)] border bg-[color-mix(in_oklab,var(--muted)_35%,transparent)] px-[11px] py-[9px]'
const FIGURE_VALUE = 'text-foreground block truncate text-lg leading-6 font-[650] tracking-[-0.01em] tabular-nums'
const FIGURE_LABEL = 'text-muted-foreground block truncate text-xs leading-4'
</script>

<template>
  <StatisticsCard :title="t('statistics.library.narrators.title')" :icon="Headphones" :hue="120" :loading="loading && !data" :error="error && !data">
    <StatisticsEmpty
      v-if="!hasData"
      :icon="Headphones"
      :title="t('statistics.library.narrators.empty.title')"
      :text="t('statistics.library.narrators.empty.text')"
    />
    <div v-else-if="data" class="@container flex min-h-0 flex-1 flex-col">
      <div class="mb-3.5 grid grid-cols-3 gap-2 @max-[480px]:grid-cols-2">
        <RouterLink
          :to="allAudiobooksLink"
          :class="FIGURE"
          class="hover:bg-muted focus-visible:outline-ring no-underline focus-visible:outline-2 focus-visible:outline-offset-2"
        >
          <b :class="FIGURE_VALUE">{{ formatCount(data.audiobookCount) }}</b>
          <span :class="FIGURE_LABEL">{{ t('statistics.library.narrators.audiobooksLabel', { count: data.audiobookCount }) }}</span>
        </RouterLink>
        <div :class="FIGURE">
          <b :class="FIGURE_VALUE">{{ formatHours(data.totalSeconds) }}</b>
          <span :class="FIGURE_LABEL">{{ t('statistics.library.narrators.ofAudio') }}</span>
        </div>
        <RouterLink
          v-if="longest"
          :to="bookLink(longest.bookId)"
          :class="FIGURE"
          class="hover:bg-muted focus-visible:outline-ring no-underline focus-visible:outline-2 focus-visible:outline-offset-2 @max-[480px]:col-span-full"
          :title="longestTitle"
        >
          <b :class="FIGURE_VALUE">{{ formatListening(longest.seconds) }}</b>
          <span :class="FIGURE_LABEL">{{ t('statistics.library.narrators.longest', { title: longestTitle }) }}</span>
        </RouterLink>
      </div>
      <ul class="m-0 grid list-none gap-0.5 p-0">
        <li v-for="narrator in narrators" :key="narrator.id">
          <StatsRow
            :to="narrator.to"
            class="grid-cols-[minmax(0,150px)_minmax(0,1fr)_132px_14px] @max-[480px]:grid-cols-[minmax(0,104px)_minmax(0,1fr)_124px_14px]"
          >
            <span class="truncate">{{ narrator.name }}</span>
            <StatsBar :value="narrator.seconds" :max="max" :color="colors.second" />
            <span class="text-muted-foreground text-end whitespace-nowrap tabular-nums"
              ><b class="text-foreground font-semibold">{{ formatListening(narrator.seconds) }}</b> ·
              {{ t('statistics.library.books', { count: narrator.books }) }}</span
            >
          </StatsRow>
        </li>
      </ul>
      <div class="text-muted-foreground mt-auto flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 pt-3 text-xs">
        <span>{{ t('statistics.library.narrators.total', { count: data.narratorTotal }) }}</span>
        <StatsLink v-if="data.noNarratorCount > 0" :to="noneLink">{{
          t('statistics.library.narrators.noNarrator', { count: data.noNarratorCount })
        }}</StatsLink>
      </div>
    </div>

    <template #insight>
      <template v-if="!hasData || !data">{{ t('statistics.library.narrators.insight.empty') }}</template>
      <i18n-t
        v-else
        :keypath="narrators[0] ? 'statistics.library.narrators.insight.lead' : 'statistics.library.narrators.insight.audioOnly'"
        tag="span"
        scope="global"
      >
        <template #audio
          ><b>{{ t('statistics.library.narrators.hoursOfAudio', { hours: formatHours(data.totalSeconds) }) }}</b></template
        >
        <template #books>{{ t('statistics.library.audiobooks', { count: data.audiobookCount }) }}</template>
        <template #narrator
          ><b>{{ narrators[0]?.name }}</b></template
        >
      </i18n-t>
    </template>
  </StatisticsCard>
</template>
