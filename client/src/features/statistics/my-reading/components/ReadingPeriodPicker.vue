<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { Check, ChevronDown } from '@lucide/vue'
import type { ReadingYearResponse } from '@bookorbit/types'
import { READING_STATS_ROLLING_PERIOD } from '@bookorbit/types'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useMyReadingPeriod, useMyReadingQuery } from '../composables/useMyReadingQuery'

const { t } = useI18n()
const { period, setPeriod } = useMyReadingPeriod()
const { data } = useMyReadingQuery<ReadingYearResponse>('reading-year')
const open = ref(false)

const currentYear = computed(() => Number(data.value?.period.today.slice(0, 4) ?? new Date().getFullYear()))
const years = computed(() => {
  const list = data.value?.availableYears ?? [currentYear.value]
  return [...new Set([currentYear.value, ...list])].sort((a, b) => b - a)
})
const active = computed(() => period.value ?? String(currentYear.value))
const label = computed(() => (active.value === READING_STATS_ROLLING_PERIOD ? t('statistics.myReading.period.rolling') : active.value))

const options = computed(() => [
  ...years.value.map((year) => ({ value: String(year), label: String(year) })),
  { value: READING_STATS_ROLLING_PERIOD, label: t('statistics.myReading.period.rolling') },
])

function choose(value: string) {
  setPeriod(value === String(currentYear.value) ? null : value)
  open.value = false
}
</script>

<template>
  <Popover v-model:open="open">
    <PopoverTrigger as-child>
      <button
        type="button"
        :aria-label="t('statistics.myReading.period.label', { period: label })"
        class="border-border text-foreground hover:bg-accent flex h-8 min-w-0 flex-1 items-center justify-between gap-1.5 rounded-md border px-3 text-sm transition-colors sm:w-auto sm:flex-none sm:justify-start"
      >
        <span class="truncate">{{ label }}</span>
        <ChevronDown class="size-3.5 opacity-60" aria-hidden="true" />
      </button>
    </PopoverTrigger>
    <PopoverContent align="end" class="w-48 p-1.5">
      <button
        v-for="option in options"
        :key="option.value"
        type="button"
        :aria-pressed="active === option.value"
        class="hover:bg-accent flex w-full items-center gap-2 rounded-xs px-2 py-1.5 text-sm"
        @click="choose(option.value)"
      >
        <Check :class="['size-3.5 shrink-0', active === option.value ? 'text-primary' : 'invisible']" aria-hidden="true" />
        <span class="truncate">{{ option.label }}</span>
      </button>
    </PopoverContent>
  </Popover>
</template>
