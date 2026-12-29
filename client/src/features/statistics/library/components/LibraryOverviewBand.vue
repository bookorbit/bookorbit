<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { HardDrive, HeartPulse, LibraryBig, Users } from '@lucide/vue'
import { LIBRARY_STATS_LOW_SCORE } from '@bookorbit/types'
import { Skeleton } from '@/components/ui/skeleton'
import { chipStyle } from '../../shared/composables/useStatisticsColors'
import { formatCount } from '../../shared/lib/format'
import { useLibraryStatsQuery } from '../composables/useLibraryStatsQuery'
import { formatSignedCount, formatStorage, storageParts } from '../lib/format'
import { lensLink } from '../lib/links'
import StatsLink from './StatsLink.vue'

const { t } = useI18n()
const { data, loading, error } = useLibraryStatsQuery('overview')

const booksChip = chipStyle(0)
const storageChip = chipStyle(215)
const authorsChip = chipStyle(270)
const scoreChip = chipStyle(140)

const empty = computed(() => (data.value?.books ?? 0) === 0)
const storage = computed(() => storageParts(data.value?.storageBytes ?? 0))
const average = computed(() => (data.value && data.value.books > 0 ? formatStorage(data.value.storageBytes / data.value.books) : ''))
const lowLink = computed(() => lensLink({ kind: 'score', low: 0, high: LIBRARY_STATS_LOW_SCORE - 1 }, data.value?.libraryIds ?? []))

const VALUE = 'text-foreground text-[26px] leading-8 font-[650] tracking-[-0.02em] whitespace-nowrap tabular-nums max-md:text-[22px] max-md:leading-7'
const DIVIDER = "before:absolute before:inset-y-1.5 before:-start-3 before:w-px before:bg-border before:content-['']"
</script>

<template>
  <section
    :aria-label="t('statistics.library.band.label')"
    class="bg-card text-card-foreground relative grid grid-cols-4 gap-x-6 gap-y-3 overflow-hidden rounded-[var(--radius)] border px-5 py-[18px] shadow-[var(--elevation-sm)] before:pointer-events-none before:absolute before:inset-0 before:bg-[linear-gradient(135deg,color-mix(in_oklab,var(--primary)_9%,transparent),transparent_60%)] before:content-[''] max-[1100px]:grid-cols-2 max-md:gap-x-4 max-md:gap-y-3.5 max-md:p-3.5"
  >
    <template v-if="loading && !data">
      <div v-for="n in 4" :key="n" class="flex items-center gap-3">
        <Skeleton class="size-10 shrink-0 rounded-[10px]" />
        <div class="flex flex-1 flex-col gap-1.5"><Skeleton class="h-3 w-20" /><Skeleton class="h-7 w-16" /><Skeleton class="h-3 w-28" /></div>
      </div>
    </template>
    <p v-else-if="error && !data" class="text-muted-foreground col-span-full text-[13px]" role="status">{{ t('statistics.card.loadError') }}</p>
    <template v-else-if="data">
      <div class="relative flex min-w-0 items-center gap-3 max-md:gap-2.5">
        <span class="grid size-10 shrink-0 place-items-center rounded-[10px] max-md:size-[34px]" :style="booksChip"
          ><LibraryBig class="size-5" aria-hidden="true"
        /></span>
        <div class="min-w-0">
          <div class="text-muted-foreground text-xs leading-4">{{ t('statistics.library.band.books') }}</div>
          <div :class="VALUE">{{ formatCount(data.books) }}</div>
          <div class="text-muted-foreground text-xs leading-4">
            <template v-if="empty">{{ t('statistics.library.band.booksEmpty') }}</template>
            <i18n-t v-else keypath="statistics.library.band.addedThisYear" tag="span" scope="global">
              <template #count
                ><b class="text-primary font-semibold">{{ formatSignedCount(data.addedThisYear) }}</b></template
              >
            </i18n-t>
          </div>
        </div>
      </div>

      <div class="relative flex min-w-0 items-center gap-3 max-md:gap-2.5" :class="DIVIDER">
        <span class="grid size-10 shrink-0 place-items-center rounded-[10px] max-md:size-[34px]" :style="storageChip"
          ><HardDrive class="size-5" aria-hidden="true"
        /></span>
        <div class="min-w-0">
          <div class="text-muted-foreground text-xs leading-4">{{ t('statistics.library.band.storage') }}</div>
          <div :class="VALUE">
            <template v-for="(part, index) in storage" :key="index"
              ><small v-if="part.unit" class="text-muted-foreground text-sm font-medium tracking-normal">{{
                (index > 0 ? ' ' : '') + part.text
              }}</small
              ><template v-else>{{ (index > 0 ? ' ' : '') + part.text }}</template></template
            >
          </div>
          <div class="text-muted-foreground text-xs leading-4">
            {{ empty ? t('statistics.library.band.storageEmpty') : t('statistics.library.band.storageAverage', { size: average }) }}
          </div>
        </div>
      </div>

      <div class="relative flex min-w-0 items-center gap-3 max-[1100px]:before:hidden max-md:gap-2.5" :class="DIVIDER">
        <span class="grid size-10 shrink-0 place-items-center rounded-[10px] max-md:size-[34px]" :style="authorsChip"
          ><Users class="size-5" aria-hidden="true"
        /></span>
        <div class="min-w-0">
          <div class="text-muted-foreground text-xs leading-4">{{ t('statistics.library.band.authors') }}</div>
          <div :class="VALUE">{{ formatCount(data.authors) }}</div>
          <div class="text-muted-foreground text-xs leading-4">
            {{
              data.series || data.publishers
                ? t('statistics.library.band.authorsSub', { series: data.series, publishers: data.publishers })
                : t('statistics.library.band.authorsEmpty')
            }}
          </div>
        </div>
      </div>

      <div class="relative flex min-w-0 items-center gap-3 max-md:gap-2.5" :class="DIVIDER">
        <span class="grid size-10 shrink-0 place-items-center rounded-[10px] max-md:size-[34px]" :style="scoreChip"
          ><HeartPulse class="size-5" aria-hidden="true"
        /></span>
        <div class="min-w-0">
          <div class="text-muted-foreground text-xs leading-4">{{ t('statistics.library.band.score') }}</div>
          <div :class="VALUE">
            {{ data.medianScore === null && !empty ? '-' : formatCount(data.medianScore ?? 0)
            }}<small class="text-muted-foreground text-sm font-medium tracking-normal">{{
              ` ${t('statistics.library.band.outOf', { max: formatCount(100) })}`
            }}</small>
          </div>
          <div class="text-muted-foreground text-xs leading-4">
            <template v-if="empty">{{ t('statistics.library.band.scoreEmpty') }}</template>
            <template v-else-if="data.medianScore === null">{{ t('statistics.library.band.scoreNone') }}</template>
            <template v-else-if="data.lowScoreCount === 0">{{
              t('statistics.library.band.scoreNoneLow', { score: formatCount(LIBRARY_STATS_LOW_SCORE) })
            }}</template>
            <i18n-t v-else keypath="statistics.library.band.scoreSub" tag="span" scope="global">
              <template #low
                ><StatsLink :to="lowLink" inline>{{
                  t('statistics.library.band.lowBooks', { count: data.lowScoreCount, score: LIBRARY_STATS_LOW_SCORE })
                }}</StatsLink></template
              >
            </i18n-t>
          </div>
        </div>
      </div>
    </template>
  </section>
</template>
