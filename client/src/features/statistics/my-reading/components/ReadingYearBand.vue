<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { CalendarDays, Clock3, Flame } from '@lucide/vue'
import type { ReadingYearResponse } from '@bookorbit/types'
import { READING_STATS_ROLLING_PERIOD } from '@bookorbit/types'
import { Skeleton } from '@/components/ui/skeleton'
import { formatNumber } from '@/i18n/formatters'
import { chipStyle } from '../../shared/composables/useStatisticsColors'
import { useMyReadingQuery } from '../composables/useMyReadingQuery'
import { diffDays, formatCount, formatHours, formatShare, formatShortDay, monthName, monthOf } from '../../shared/lib/format'

const { t } = useI18n()
const { data, loading, error } = useMyReadingQuery<ReadingYearResponse>('reading-year')

const timeChip = chipStyle(0)
const streakChip = chipStyle(225)
const daysChip = chipStyle(270)

const isRolling = computed(() => data.value?.period.key === READING_STATS_ROLLING_PERIOD)
const isCurrent = computed(() => !!data.value && data.value.period.endDay >= data.value.period.today)

const timeSub = computed(() => {
  const d = data.value
  if (!d) return { delta: '', against: '' }
  const deltaHours = Math.round((d.totalSeconds - d.previousTotalSeconds) / 3600)
  const delta = formatNumber(deltaHours, { style: 'unit', unit: 'hour', unitDisplay: 'narrow', signDisplay: 'exceptZero' })
  const against = isRolling.value ? t('statistics.myReading.band.previous12Months') : String(Number(d.period.key) - 1)
  return { delta, against }
})
const noTimeYet = computed(() => !!data.value && data.value.totalSeconds === 0 && data.value.previousTotalSeconds === 0)

const goalFraction = computed(() => {
  const d = data.value
  if (!d?.goalBooks) return 0
  return Math.min(1, d.finishedCount / d.goalBooks)
})
const ringDash = computed(() => `${(goalFraction.value * 100.5).toFixed(1)} 101`)
const goalTimes = computed(() => (data.value?.goalBooks ? Math.floor(data.value.finishedCount / data.value.goalBooks) : 0))

const goalSub = computed(() => {
  const d = data.value
  if (!d) return ''
  if (!d.goalBooks) return t('statistics.myReading.band.noGoal')
  if (d.finishedCount === 0) return t('statistics.myReading.band.goalBooks', { count: d.goalBooks })
  if (d.finishedCount >= d.goalBooks && d.goalReachedOn) return ''
  return t('statistics.myReading.band.toGo', { count: d.goalBooks - d.finishedCount })
})
const goalPassedMonth = computed(() => (data.value?.goalReachedOn ? monthName(monthOf(data.value.goalReachedOn)) : ''))

const daysShare = computed(() => (data.value ? formatShare(data.value.daysRead, data.value.daysElapsed) : ''))
const daysSubKey = computed(() => (isCurrent.value ? 'statistics.myReading.band.daysShareSoFar' : 'statistics.myReading.band.daysSharePast'))
const bestStreakEnd = computed(() => (data.value?.longestStreakEnd ? formatShortDay(data.value.longestStreakEnd) : ''))
const elapsed = computed(() =>
  data.value
    ? Math.max(
        0,
        diffDays(
          data.value.period.startDay,
          data.value.period.today < data.value.period.endDay ? data.value.period.today : data.value.period.endDay,
        ) + 1,
      )
    : 0,
)
</script>

<template>
  <section
    :aria-label="t('statistics.myReading.band.label')"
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
        <span class="grid size-10 shrink-0 place-items-center rounded-[10px] max-md:size-[34px]" :style="timeChip"
          ><Clock3 class="size-5" aria-hidden="true"
        /></span>
        <div class="min-w-0">
          <div class="text-muted-foreground text-xs leading-4">{{ t('statistics.myReading.band.time') }}</div>
          <div
            class="text-foreground text-[26px] leading-8 font-[650] tracking-[-0.02em] whitespace-nowrap tabular-nums max-md:text-[22px] max-md:leading-7"
          >
            {{ formatHours(data.totalSeconds) }}
          </div>
          <div class="text-muted-foreground text-xs leading-4">
            <template v-if="noTimeYet">{{ t('statistics.myReading.band.timeEmpty') }}</template>
            <i18n-t v-else keypath="statistics.myReading.band.timeDelta" tag="span" scope="global">
              <template #delta
                ><b class="text-primary font-semibold">{{ timeSub.delta }}</b></template
              >
              <template #against>{{ timeSub.against }}</template>
            </i18n-t>
          </div>
        </div>
      </div>

      <div
        class="relative flex min-w-0 items-center gap-3 before:absolute before:inset-y-1.5 before:-start-3 before:w-px before:bg-border before:content-[''] max-md:gap-2.5"
      >
        <svg class="shrink-0" width="40" height="40" viewBox="0 0 40 40" aria-hidden="true">
          <circle cx="20" cy="20" r="16" fill="none" stroke="var(--muted)" stroke-width="5" />
          <circle
            cx="20"
            cy="20"
            r="16"
            fill="none"
            stroke="var(--primary)"
            stroke-width="5"
            stroke-linecap="round"
            :stroke-dasharray="ringDash"
            transform="rotate(-90 20 20)"
          />
        </svg>
        <div class="min-w-0">
          <div class="text-muted-foreground text-xs leading-4">{{ t('statistics.myReading.band.finished') }}</div>
          <div
            class="text-foreground text-[26px] leading-8 font-[650] tracking-[-0.02em] whitespace-nowrap tabular-nums max-md:text-[22px] max-md:leading-7"
          >
            {{ formatCount(data.finishedCount)
            }}<small v-if="data.goalBooks" class="text-muted-foreground text-sm font-medium tracking-normal">
              / {{ formatCount(data.goalBooks) }}</small
            >
          </div>
          <div class="text-muted-foreground text-xs leading-4">
            <template v-if="goalSub">{{ goalSub }}</template>
            <i18n-t v-else-if="goalTimes >= 2" keypath="statistics.myReading.band.goalPassedTimes" tag="span" scope="global">
              <template #goal>{{ formatCount(data.goalBooks ?? 0) }}</template>
              <template #month>{{ goalPassedMonth }}</template>
              <template #times
                ><b class="text-primary font-semibold">{{ t('statistics.myReading.band.times', { count: goalTimes }) }}</b></template
              >
            </i18n-t>
            <template v-else>{{
              t('statistics.myReading.band.goalPassed', { goal: formatCount(data.goalBooks ?? 0), month: goalPassedMonth })
            }}</template>
          </div>
        </div>
      </div>

      <div
        class="relative flex min-w-0 items-center gap-3 before:absolute before:inset-y-1.5 before:-start-3 before:w-px before:bg-border before:content-[''] max-[1100px]:before:hidden max-md:gap-2.5"
      >
        <span class="grid size-10 shrink-0 place-items-center rounded-[10px] max-md:size-[34px]" :style="streakChip"
          ><Flame class="size-5" aria-hidden="true"
        /></span>
        <div class="min-w-0">
          <div class="text-muted-foreground text-xs leading-4">{{ t('statistics.myReading.band.streak') }}</div>
          <div
            class="text-foreground text-[26px] leading-8 font-[650] tracking-[-0.02em] whitespace-nowrap tabular-nums max-md:text-[22px] max-md:leading-7"
          >
            {{ formatCount(data.currentStreak)
            }}<small class="text-muted-foreground text-sm font-medium tracking-normal">{{
              ` ${t('statistics.myReading.band.dayUnit', { count: data.currentStreak })}`
            }}</small>
          </div>
          <div class="text-muted-foreground text-xs leading-4">
            {{
              data.longestStreak && bestStreakEnd
                ? t('statistics.myReading.band.bestStreak', {
                    days: t('statistics.myReading.band.dayCount', { count: data.longestStreak }),
                    date: bestStreakEnd,
                  })
                : t('statistics.myReading.band.streakEmpty')
            }}
          </div>
        </div>
      </div>

      <div
        class="relative flex min-w-0 items-center gap-3 before:absolute before:inset-y-1.5 before:-start-3 before:w-px before:bg-border before:content-[''] max-md:gap-2.5"
      >
        <span class="grid size-10 shrink-0 place-items-center rounded-[10px] max-md:size-[34px]" :style="daysChip"
          ><CalendarDays class="size-5" aria-hidden="true"
        /></span>
        <div class="min-w-0">
          <div class="text-muted-foreground text-xs leading-4">{{ t('statistics.myReading.band.days') }}</div>
          <div
            class="text-foreground text-[26px] leading-8 font-[650] tracking-[-0.02em] whitespace-nowrap tabular-nums max-md:text-[22px] max-md:leading-7"
          >
            {{ formatCount(data.daysRead)
            }}<small class="text-muted-foreground text-sm font-medium tracking-normal"> / {{ formatCount(data.daysElapsed || elapsed) }}</small>
          </div>
          <div class="text-muted-foreground text-xs leading-4">{{ t(daysSubKey, { share: daysShare }) }}</div>
        </div>
      </div>
    </template>
  </section>
</template>
