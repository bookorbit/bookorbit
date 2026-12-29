<script setup lang="ts">
import { computed } from 'vue'
import type { ChartConfigEntry, StatisticsChartId } from '@bookorbit/types'
import { layoutCards, type StatisticsCardEntry } from '../../shared/lib/card-layout'
import AuthorsCard from './AuthorsCard.vue'
import BookLengthCard from './BookLengthCard.vue'
import FormatsCard from './FormatsCard.vue'
import GenresCard from './GenresCard.vue'
import GrowthCard from './GrowthCard.vue'
import LanguagesCard from './LanguagesCard.vue'
import LibraryOverviewBand from './LibraryOverviewBand.vue'
import MetadataHealthCard from './MetadataHealthCard.vue'
import NarratorsCard from './NarratorsCard.vue'
import PublishedCard from './PublishedCard.vue'
import PublishersCard from './PublishersCard.vue'
import ReadSoFarCard from './ReadSoFarCard.vue'
import SeriesCard from './SeriesCard.vue'
import StorageCard from './StorageCard.vue'

const props = defineProps<{ charts: ChartConfigEntry[] }>()

const CARDS: Partial<Record<StatisticsChartId, StatisticsCardEntry>> = {
  'library-overview': { component: LibraryOverviewBand, full: true },
  'metadata-health': { component: MetadataHealthCard, full: true },
  'library-formats': { component: FormatsCard, full: false },
  'library-storage': { component: StorageCard, full: false },
  'library-genres': { component: GenresCard, full: false },
  'library-series': { component: SeriesCard, full: false },
  'publication-years': { component: PublishedCard, full: false },
  'book-length': { component: BookLengthCard, full: false },
  'library-languages': { component: LanguagesCard, full: false },
  'library-narrators': { component: NarratorsCard, full: false },
  'read-so-far': { component: ReadSoFarCard, full: true },
  'library-authors': { component: AuthorsCard, full: false },
  'library-publishers': { component: PublishersCard, full: false },
  'library-growth': { component: GrowthCard, full: true },
}

const layout = computed(() => layoutCards(props.charts, CARDS))
</script>

<template>
  <div class="grid grid-cols-2 items-stretch gap-4 pb-8 max-md:grid-cols-1 max-md:gap-3">
    <component :is="item.component" v-for="item in layout" :key="item.id" :class="item.wide && 'col-span-2 max-md:col-span-1'" />
  </div>
</template>
