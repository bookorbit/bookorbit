import type { Component } from 'vue'
import {
  BarChart3,
  BookCheck,
  BookOpen,
  CalendarDays,
  CalendarRange,
  Clock3,
  Gauge,
  GitMerge,
  Globe,
  HardDrive,
  Headphones,
  Hourglass,
  Layers,
  LibraryBig,
  ListChecks,
  PieChart,
  ShieldCheck,
  Sparkles,
  Tag,
  Timer,
  TrendingUp,
  Users,
} from '@lucide/vue'

import { DEFAULT_LIBRARY_CHART_ORDER, DEFAULT_USER_CHART_ORDER, type StatisticsChartId } from '@bookorbit/types'

export type StatisticsChartSize = '1x1' | '2x1' | '2x2' | '1x2' | '3x1' | '4x1'
export type StatisticsChartCategory = 'library' | 'user'

export interface StatisticsChartMetaEntry {
  label: string
  /** Translated name; the library charts still carry only `label`. */
  labelKey?: string
  icon: Component
  size: StatisticsChartSize
  category: StatisticsChartCategory
}

export const STATISTICS_CHART_META: Record<StatisticsChartId, StatisticsChartMetaEntry> = {
  'format-distribution': {
    label: 'Format Distribution',
    icon: PieChart,
    size: '1x1',
    category: 'library',
  },
  'language-distribution': {
    label: 'Language Distribution',
    icon: Globe,
    size: '1x1',
    category: 'library',
  },
  'books-added-over-time': {
    label: 'Books Added Over Time',
    icon: TrendingUp,
    size: '2x1',
    category: 'library',
  },
  'storage-by-format': {
    label: 'Storage by Format',
    icon: HardDrive,
    size: '1x1',
    category: 'library',
  },
  'publication-decade': {
    label: 'Publication Decade',
    icon: CalendarDays,
    size: '1x1',
    category: 'library',
  },
  'top-authors': {
    label: 'Top 25 Authors',
    icon: Users,
    size: '2x1',
    category: 'library',
  },
  'metadata-completeness': {
    label: 'Metadata Completeness',
    icon: ListChecks,
    size: '1x1',
    category: 'library',
  },
  'genre-distribution': {
    label: 'Genre Distribution',
    icon: Tag,
    size: '2x1',
    category: 'library',
  },
  'metadata-score-distribution': {
    label: 'Metadata Score Distribution',
    icon: BarChart3,
    size: '1x1',
    category: 'library',
  },
  'library-metadata-completeness': {
    label: 'Library Metadata Completeness',
    icon: ListChecks,
    size: '2x1',
    category: 'library',
  },
  'genre-cooccurrence': {
    label: 'Genre Co-occurrence',
    icon: GitMerge,
    size: '2x2',
    category: 'library',
  },
  'format-share-over-time': {
    label: 'Format Share Over Time',
    icon: TrendingUp,
    size: '2x1',
    category: 'library',
  },
  'page-count-distribution': {
    label: 'Page Count Distribution',
    icon: BookOpen,
    size: '1x1',
    category: 'library',
  },
  'metadata-freshness-gauge': {
    label: 'Metadata Freshness',
    icon: Gauge,
    size: '1x1',
    category: 'library',
  },
  'library-integrity-gauge': {
    label: 'Library Integrity',
    icon: ShieldCheck,
    size: '1x1',
    category: 'library',
  },
  'acquisition-lag-scatter': {
    label: 'Acquisition Lag',
    icon: CalendarRange,
    size: '1x1',
    category: 'library',
  },
  'largest-books': {
    label: 'Top 50 Largest Books',
    icon: HardDrive,
    size: '2x1',
    category: 'library',
  },
  'top-series': {
    label: 'Top 50 Series',
    icon: Layers,
    size: '2x1',
    category: 'library',
  },
  'publication-year-timeline': {
    label: 'Publication Year Timeline',
    icon: TrendingUp,
    size: '4x1',
    category: 'library',
  },
  'reading-year': { label: 'Your reading year', labelKey: 'statistics.myReading.band.label', icon: Sparkles, size: '4x1', category: 'user' },
  'reading-calendar': {
    label: 'Reading calendar',
    labelKey: 'statistics.myReading.calendar.title',
    icon: CalendarDays,
    size: '4x1',
    category: 'user',
  },
  'books-finished': { label: 'Books finished', labelKey: 'statistics.myReading.finished.title', icon: BookCheck, size: '2x1', category: 'user' },
  'reading-rhythm': { label: 'Reading rhythm', labelKey: 'statistics.myReading.rhythm.title', icon: Clock3, size: '2x1', category: 'user' },
  nightstand: { label: 'On your nightstand', labelKey: 'statistics.myReading.nightstand.title', icon: BookOpen, size: '2x1', category: 'user' },
  'genre-hours': { label: 'Where your hours go', labelKey: 'statistics.myReading.genres.title', icon: LibraryBig, size: '2x1', category: 'user' },
  'finished-shelf': { label: 'Finished shelf', labelKey: 'statistics.myReading.shelf.title', icon: LibraryBig, size: '4x1', category: 'user' },
  'time-to-finish': { label: 'Time to finish', labelKey: 'statistics.myReading.timeToFinish.title', icon: Hourglass, size: '2x1', category: 'user' },
  'where-you-stop': { label: 'Where you stop', labelKey: 'statistics.myReading.stop.title', icon: TrendingUp, size: '2x1', category: 'user' },
  'session-length': { label: 'Session length', labelKey: 'statistics.myReading.length.title', icon: Timer, size: '2x1', category: 'user' },
  'how-you-read': { label: 'How you read', labelKey: 'statistics.myReading.how.title', icon: Headphones, size: '2x1', category: 'user' },
}

export const LIBRARY_CHART_IDS: StatisticsChartId[] = DEFAULT_LIBRARY_CHART_ORDER.filter((id): id is StatisticsChartId => id in STATISTICS_CHART_META)

export const USER_CHART_IDS: StatisticsChartId[] = DEFAULT_USER_CHART_ORDER.filter((id): id is StatisticsChartId => id in STATISTICS_CHART_META)

export const STATISTICS_CHART_IDS: StatisticsChartId[] = [...LIBRARY_CHART_IDS, ...USER_CHART_IDS]
