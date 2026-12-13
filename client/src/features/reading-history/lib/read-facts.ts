import {
  READING_SESSION_SOURCE_BUCKET_LABELS,
  toReadingSessionSourceBucket,
  type ReadingHistoryItem,
  type ReadingSessionSourceBucket,
} from '@bookorbit/types'
import { seriesPlaceLabel } from '@/features/series/lib/series-place-label'
import { SOURCE_BUCKET_COLOR_TOKENS } from '@/features/statistics/lib/source-bucket-colors'

type Translate = (key: string, values?: Record<string, unknown>) => string

export interface SourceBadge {
  bucket: ReadingSessionSourceBucket
  label: string
  color: string
}

/** Where a read happened, one entry per app or device, in the order the charts list them. */
export function sourceBadges(sources: ReadingHistoryItem['sources']): SourceBadge[] {
  const buckets = new Set(sources.map((source) => toReadingSessionSourceBucket(source)))
  return [...buckets].map((bucket) => ({
    bucket,
    label: READING_SESSION_SOURCE_BUCKET_LABELS[bucket],
    color: `var(${SOURCE_BUCKET_COLOR_TOKENS[bucket]})`,
  }))
}

export function sourceBucketColor(bucket: ReadingSessionSourceBucket): string {
  return `var(${SOURCE_BUCKET_COLOR_TOKENS[bucket]})`
}

/** The book's place in its series: "Dune #2", or "Wired · March 2026" for an issue of a magazine. Empty for a book in none. */
export function readSeriesLine(
  t: Translate,
  { seriesName, seriesIndex, issue }: Pick<ReadingHistoryItem, 'seriesName' | 'seriesIndex' | 'issue'>,
): string {
  if (!seriesName) return ''
  if (issue) return seriesPlaceLabel(t, { seriesName, seriesIndex, kind: 'periodical', issue })
  return seriesIndex ? `${seriesName} #${seriesIndex}` : seriesName
}

/** A reread is any completed read after a book's first. */
export function isReread(item: Pick<ReadingHistoryItem, 'outcome' | 'readNumber'>): boolean {
  return item.outcome === 'completed' && (item.readNumber ?? 1) > 1
}
