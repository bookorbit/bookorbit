<script setup lang="ts">
import { computed } from 'vue'
import type { ChartConfigEntry, StatisticsChartId } from '@bookorbit/types'
import { layoutCards, type StatisticsCardEntry } from '../../shared/lib/card-layout'
import BooksFinishedCard from './BooksFinishedCard.vue'
import FinishedShelfCard from './FinishedShelfCard.vue'
import GenreHoursCard from './GenreHoursCard.vue'
import HowYouReadCard from './HowYouReadCard.vue'
import NightstandCard from './NightstandCard.vue'
import ReadingCalendarCard from './ReadingCalendarCard.vue'
import ReadingDayDrawer from './ReadingDayDrawer.vue'
import ReadingRhythmCard from './ReadingRhythmCard.vue'
import ReadingYearBand from './ReadingYearBand.vue'
import SessionLengthCard from './SessionLengthCard.vue'
import TimeToFinishCard from './TimeToFinishCard.vue'
import WhereYouStopCard from './WhereYouStopCard.vue'

const props = defineProps<{ charts: ChartConfigEntry[] }>()

const CARDS: Partial<Record<StatisticsChartId, StatisticsCardEntry>> = {
  'reading-year': { component: ReadingYearBand, full: true },
  'reading-calendar': { component: ReadingCalendarCard, full: true },
  'books-finished': { component: BooksFinishedCard, full: false },
  'reading-rhythm': { component: ReadingRhythmCard, full: false },
  nightstand: { component: NightstandCard, full: false },
  'genre-hours': { component: GenreHoursCard, full: false },
  'finished-shelf': { component: FinishedShelfCard, full: true },
  'time-to-finish': { component: TimeToFinishCard, full: false },
  'where-you-stop': { component: WhereYouStopCard, full: false },
  'session-length': { component: SessionLengthCard, full: false },
  'how-you-read': { component: HowYouReadCard, full: false },
}

const layout = computed(() => layoutCards(props.charts, CARDS))
</script>

<template>
  <div class="grid grid-cols-2 items-stretch gap-4 pb-8 max-md:grid-cols-1 max-md:gap-3">
    <component :is="item.component" v-for="item in layout" :key="item.id" :class="item.wide && 'col-span-2 max-md:col-span-1'" />
    <ReadingDayDrawer />
  </div>
</template>
