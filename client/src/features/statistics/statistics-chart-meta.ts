import type { Component } from 'vue'
import {
  BookCheck,
  BookOpen,
  Building,
  CalendarDays,
  CalendarRange,
  Clock3,
  FileType,
  Headphones,
  HeartPulse,
  Hourglass,
  Languages,
  Layers,
  LibraryBig,
  Ruler,
  Sparkles,
  Tags,
  Timer,
  TrendingUp,
  UserRound,
  Weight,
} from '@lucide/vue'

import { DEFAULT_LIBRARY_CHART_ORDER, DEFAULT_USER_CHART_ORDER, type StatisticsChartId } from '@bookorbit/types'

export type StatisticsChartCategory = 'library' | 'user'

export interface StatisticsChartMetaEntry {
  /** The card's name in the Configure sheet. */
  labelKey: string
  icon: Component
  category: StatisticsChartCategory
}

export const STATISTICS_CHART_META: Record<StatisticsChartId, StatisticsChartMetaEntry> = {
  'library-overview': { labelKey: 'statistics.library.band.label', icon: LibraryBig, category: 'library' },
  'metadata-health': { labelKey: 'statistics.library.health.title', icon: HeartPulse, category: 'library' },
  'library-formats': { labelKey: 'statistics.library.formats.title', icon: FileType, category: 'library' },
  'library-storage': { labelKey: 'statistics.library.storage.title', icon: Weight, category: 'library' },
  'library-genres': { labelKey: 'statistics.library.genres.title', icon: Tags, category: 'library' },
  'library-series': { labelKey: 'statistics.library.series.title', icon: Layers, category: 'library' },
  'publication-years': { labelKey: 'statistics.library.published.title', icon: CalendarRange, category: 'library' },
  'book-length': { labelKey: 'statistics.library.length.title', icon: Ruler, category: 'library' },
  'library-languages': { labelKey: 'statistics.library.languages.title', icon: Languages, category: 'library' },
  'library-narrators': { labelKey: 'statistics.library.narrators.title', icon: Headphones, category: 'library' },
  'read-so-far': { labelKey: 'statistics.library.read.title', icon: BookCheck, category: 'library' },
  'library-authors': { labelKey: 'statistics.library.authors.title', icon: UserRound, category: 'library' },
  'library-publishers': { labelKey: 'statistics.library.publishers.title', icon: Building, category: 'library' },
  'library-growth': { labelKey: 'statistics.library.growth.title', icon: TrendingUp, category: 'library' },
  'reading-year': { labelKey: 'statistics.myReading.band.label', icon: Sparkles, category: 'user' },
  'reading-calendar': { labelKey: 'statistics.myReading.calendar.title', icon: CalendarDays, category: 'user' },
  'books-finished': { labelKey: 'statistics.myReading.finished.title', icon: BookCheck, category: 'user' },
  'reading-rhythm': { labelKey: 'statistics.myReading.rhythm.title', icon: Clock3, category: 'user' },
  nightstand: { labelKey: 'statistics.myReading.nightstand.title', icon: BookOpen, category: 'user' },
  'genre-hours': { labelKey: 'statistics.myReading.genres.title', icon: LibraryBig, category: 'user' },
  'finished-shelf': { labelKey: 'statistics.myReading.shelf.title', icon: LibraryBig, category: 'user' },
  'time-to-finish': { labelKey: 'statistics.myReading.timeToFinish.title', icon: Hourglass, category: 'user' },
  'where-you-stop': { labelKey: 'statistics.myReading.stop.title', icon: TrendingUp, category: 'user' },
  'session-length': { labelKey: 'statistics.myReading.length.title', icon: Timer, category: 'user' },
  'how-you-read': { labelKey: 'statistics.myReading.how.title', icon: Headphones, category: 'user' },
}

export const LIBRARY_CHART_IDS: StatisticsChartId[] = DEFAULT_LIBRARY_CHART_ORDER.filter((id): id is StatisticsChartId => id in STATISTICS_CHART_META)

export const USER_CHART_IDS: StatisticsChartId[] = DEFAULT_USER_CHART_ORDER.filter((id): id is StatisticsChartId => id in STATISTICS_CHART_META)

export const STATISTICS_CHART_IDS: StatisticsChartId[] = [...LIBRARY_CHART_IDS, ...USER_CHART_IDS]
