import {
  LIBRARY_STATS_LOW_SCORE,
  METADATA_HEALTH_GRADES,
  METADATA_RECENT_FETCH_MONTHS,
  type MetadataHealthField,
  type ReadSoFarGroup,
  type RuleField,
  type StatisticsLens,
  type StatisticsLensRange,
} from '@bookorbit/types'
import { i18n } from '@/i18n'
import { formatDate, formatNumber } from '@/i18n/formatters'
import { fieldLabel, operatorLabel } from '@/features/book/lib/filter-labels'
import { formatFileFormat } from '../../library/lib/format'
import { languageDisplayName } from '../../library/lib/languages'

// The global composer, as the filter labels use it: these run in computeds and in tests alike, and
// Composer.t tracks the active locale.
const t = i18n.global.t

/** Names a lens carries only as an id, looked up by the page. */
export interface LensNames {
  narrator?: string | null
}

/** The lens as the toolbar chip shows it, in the shape of a Smart Scope rule chip. */
export interface LensFilterParts {
  field: string
  operator: string
  /** Null for a condition the operator states in full, such as "is missing". */
  value: string | null
}

const MISSING_TITLES: Record<MetadataHealthField, () => string> = {
  cover: () => t('statistics.lens.title.missing.cover'),
  authors: () => t('statistics.lens.title.missing.authors'),
  description: () => t('statistics.lens.title.missing.description'),
  genres: () => t('statistics.lens.title.missing.genres'),
  publisher: () => t('statistics.lens.title.missing.publisher'),
  year: () => t('statistics.lens.title.missing.year'),
  language: () => t('statistics.lens.title.missing.language'),
  isbn: () => t('statistics.lens.title.missing.isbn'),
  pages: () => t('statistics.lens.title.missing.pages'),
}

/** The filter field each missing detail is, so the chip reads like the rule the Filters panel would build. */
const MISSING_FIELDS: Record<MetadataHealthField, RuleField> = {
  cover: 'cover',
  authors: 'author',
  description: 'description',
  genres: 'genre',
  publisher: 'publisher',
  year: 'publishedYear',
  language: 'language',
  isbn: 'isbn',
  pages: 'pageCount',
}

const READ_TITLES: Record<ReadSoFarGroup, () => string> = {
  finished: () => t('statistics.lens.title.read.finished'),
  reading: () => t('statistics.lens.title.read.reading'),
  paused: () => t('statistics.lens.title.read.paused'),
  'not-started': () => t('statistics.lens.title.read.notStarted'),
}

const READ_GROUPS: Record<ReadSoFarGroup, () => string> = {
  finished: () => t('statistics.library.read.groups.finished'),
  reading: () => t('statistics.library.read.groups.reading'),
  paused: () => t('statistics.library.read.groups.paused'),
  'not-started': () => t('statistics.library.read.groups.notStarted'),
}

const GRADE_NAMES: Record<(typeof METADATA_HEALTH_GRADES)[number]['grade'], () => string> = {
  excellent: () => t('statistics.library.health.grades.excellent'),
  great: () => t('statistics.library.health.grades.great'),
  good: () => t('statistics.library.health.grades.good'),
  fair: () => t('statistics.library.health.grades.fair'),
  poor: () => t('statistics.library.health.grades.poor'),
}

/** A year as a label, in the locale's digits and with no thousands separator. */
function yearText(year: number): string {
  return formatNumber(year, { useGrouping: false })
}

function monthText(month: string): string {
  return formatDate(new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1, 15, 12)), {
    timeZone: 'UTC',
    month: 'long',
    year: 'numeric',
  })
}

function languageText(key: string): string {
  return languageDisplayName({ key, spelling: null })
}

function gradeOf(low: number, high: number): string | null {
  const grade = METADATA_HEALTH_GRADES.find((entry) => entry.low === low && entry.high === high)
  return grade ? GRADE_NAMES[grade.grade]() : null
}

/** Page counts are whole, so a range under `high` ends on the page before it, as the length card writes it. */
function lastPage(high: number): number {
  return high - 1
}

function rangeValue(range: StatisticsLensRange, unit: 'pages' | 'hours'): string {
  if (range.high === null) {
    return unit === 'pages'
      ? t('statistics.lens.filter.orMore', { low: formatNumber(range.low) })
      : t('statistics.lens.filter.hoursFrom', { low: range.low })
  }
  return unit === 'pages'
    ? t('statistics.lens.filter.range', { low: formatNumber(range.low), high: formatNumber(lastPage(range.high)) })
    : t('statistics.lens.filter.hoursRange', { low: formatNumber(range.low), high: range.high })
}

/** The page's title for a lens: what the group of books is, in a few words. */
export function lensTitle(lens: StatisticsLens, names: LensNames = {}): string {
  switch (lens.kind) {
    case 'missing':
      return MISSING_TITLES[lens.field]()
    case 'score': {
      const grade = gradeOf(lens.low, lens.high)
      if (grade) return t('statistics.lens.title.scoreGrade', { grade })
      if (lens.low === 0 && lens.high === LIBRARY_STATS_LOW_SCORE - 1)
        return t('statistics.lens.title.scoreUnder', { score: formatNumber(LIBRARY_STATS_LOW_SCORE) })
      return t('statistics.lens.title.score', { low: formatNumber(lens.low), high: formatNumber(lens.high) })
    }
    case 'fetched':
      if (lens.age === 'never') return t('statistics.lens.title.fetchedNever')
      return lens.age === 'recent'
        ? t('statistics.lens.title.fetchedRecent', { months: METADATA_RECENT_FETCH_MONTHS })
        : t('statistics.lens.title.fetchedStale', { months: METADATA_RECENT_FETCH_MONTHS })
    case 'files':
      return t('statistics.lens.title.filesMissing')
    case 'format':
      return t('statistics.lens.title.format', { format: formatFileFormat(lens.format) })
    case 'language':
      return lens.key === null ? t('statistics.lens.title.languageNone') : t('statistics.lens.title.language', { language: languageText(lens.key) })
    case 'decade':
      return t('statistics.lens.title.decade', { start: yearText(lens.decade), end: yearText(lens.decade + 9) })
    case 'year':
      return lens.year === null ? t('statistics.lens.title.yearUnknown') : t('statistics.lens.title.year', { year: yearText(lens.year) })
    case 'pages': {
      const range = lens.range
      if (range === null) return t('statistics.lens.title.pagesUnknown')
      if (range.high !== null) return t('statistics.lens.title.pages', { low: formatNumber(range.low), high: lastPage(range.high) })
      return range.low === 0 ? t('statistics.lens.title.pagesAny') : t('statistics.lens.title.pagesFrom', { low: range.low })
    }
    case 'hours': {
      const range = lens.range
      if (range.high !== null) return t('statistics.lens.title.hours', { low: formatNumber(range.low), high: range.high })
      return range.low === 0 ? t('statistics.lens.title.hoursAny') : t('statistics.lens.title.hoursFrom', { low: range.low })
    }
    case 'publisher':
      return lens.name === null ? t('statistics.lens.title.publisherNone') : t('statistics.lens.title.publisher', { publisher: lens.name })
    case 'narrator':
      if (lens.narratorId === null) return t('statistics.lens.title.narratorNone')
      return names.narrator ? t('statistics.lens.title.narrator', { narrator: names.narrator }) : t('statistics.lens.title.narratorUnknown')
    case 'genre':
      return t('statistics.lens.title.genreNone')
    case 'read':
      return READ_TITLES[lens.group]()
    case 'added':
      return 'year' in lens
        ? t('statistics.lens.title.addedYear', { year: yearText(lens.year) })
        : t('statistics.lens.title.addedMonth', { month: monthText(lens.month) })
  }
}

/** The fixed lens as a read-only chip beside the toolbar's own filters. */
export function lensFilterParts(lens: StatisticsLens, names: LensNames = {}): LensFilterParts {
  const is = operatorLabel('eq')
  const missing = (field: RuleField): LensFilterParts => ({ field: fieldLabel(field), operator: operatorLabel('isMissing'), value: null })
  switch (lens.kind) {
    case 'missing':
      return missing(MISSING_FIELDS[lens.field])
    case 'score':
      return {
        field: fieldLabel('metadataScore'),
        operator: is,
        value: t('statistics.lens.filter.range', { low: formatNumber(lens.low), high: formatNumber(lens.high) }),
      }
    case 'fetched':
      return {
        field: t('statistics.lens.filter.lastFetched'),
        operator: '',
        value:
          lens.age === 'never'
            ? t('statistics.lens.filter.never')
            : lens.age === 'recent'
              ? t('statistics.lens.filter.withinMonths', { months: METADATA_RECENT_FETCH_MONTHS })
              : t('statistics.lens.filter.overMonthsAgo', { months: METADATA_RECENT_FETCH_MONTHS }),
      }
    case 'files':
      return { field: fieldLabel('fileAvailability'), operator: '', value: t('statistics.lens.filter.missingOnDisk') }
    case 'format':
      return { field: fieldLabel('format'), operator: is, value: formatFileFormat(lens.format) }
    case 'language':
      return lens.key === null ? missing('language') : { field: fieldLabel('language'), operator: is, value: languageText(lens.key) }
    case 'decade':
      return {
        field: fieldLabel('publishedYear'),
        operator: is,
        value: t('statistics.lens.filter.range', { low: yearText(lens.decade), high: yearText(lens.decade + 9) }),
      }
    case 'year':
      return lens.year === null ? missing('publishedYear') : { field: fieldLabel('publishedYear'), operator: is, value: yearText(lens.year) }
    case 'pages':
      if (lens.range === null) return missing('pageCount')
      if (lens.range.low === 0 && lens.range.high === null)
        return { field: fieldLabel('pageCount'), operator: operatorLabel('isPresent'), value: null }
      return { field: fieldLabel('pageCount'), operator: is, value: rangeValue(lens.range, 'pages') }
    case 'hours':
      if (lens.range.low === 0 && lens.range.high === null)
        return { field: t('statistics.lens.filter.listeningLength'), operator: operatorLabel('isPresent'), value: null }
      return { field: t('statistics.lens.filter.listeningLength'), operator: is, value: rangeValue(lens.range, 'hours') }
    case 'publisher':
      return lens.name === null ? missing('publisher') : { field: fieldLabel('publisher'), operator: is, value: lens.name }
    case 'narrator':
      if (lens.narratorId === null) return missing('narrator')
      return { field: fieldLabel('narrator'), operator: is, value: names.narrator ?? t('statistics.lens.filter.oneNarrator') }
    case 'genre':
      return missing('genre')
    case 'read':
      return { field: fieldLabel('readStatus'), operator: is, value: READ_GROUPS[lens.group]() }
    case 'added':
      return { field: fieldLabel('addedAt'), operator: is, value: 'year' in lens ? yearText(lens.year) : monthText(lens.month) }
  }
}

/** The icon of the card each kind of lens comes from; a missing detail keeps the checklist the mock drew. */
export function lensIcon(lens: StatisticsLens): string {
  switch (lens.kind) {
    case 'missing':
      return 'ListChecks'
    case 'score':
    case 'fetched':
    case 'files':
      return 'HeartPulse'
    case 'format':
      return 'FileType'
    case 'language':
      return 'Languages'
    case 'decade':
    case 'year':
      return 'CalendarRange'
    case 'pages':
    case 'hours':
      return 'Ruler'
    case 'publisher':
      return 'Building'
    case 'narrator':
      return 'Headphones'
    case 'genre':
      return 'Tags'
    case 'read':
      return 'BookCheck'
    case 'added':
      return 'TrendingUp'
  }
}
