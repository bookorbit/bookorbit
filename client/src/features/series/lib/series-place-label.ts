import type { BookIssue, SeriesIndex, SeriesKind, SeriesUnit } from '@bookorbit/types'
import { issueTitleText } from './issue-label'
import { seriesNameWithPosition } from './series-unit-label'

type Translate = (key: string, values?: Record<string, unknown>) => string

export type SeriesPlace = {
  seriesName: string
  seriesIndex: SeriesIndex | null
  unit?: SeriesUnit | null
  volumeIndex?: SeriesIndex | null
  /** `periodical` for a magazine, whose issue is named by its date. */
  kind?: SeriesKind | null
  issue?: BookIssue | null
}

/** Where a book sits in its series, on one line: "Dune Vol. 3", or "Wired · March 2026" for an issue of a magazine. */
export function seriesPlaceLabel(t: Translate, { seriesName, seriesIndex, unit, volumeIndex, kind, issue }: SeriesPlace): string {
  if (kind !== 'periodical' || !issue) return seriesNameWithPosition(t, seriesName, seriesIndex, unit, volumeIndex)
  const name = issueTitleText(t, issue, '')
  return name ? `${seriesName} · ${name}` : seriesName
}

/** Who wrote a book, or which issue of its magazine it is for one without authors. Empty when neither is known. */
export function creditText(
  t: Translate,
  { authors, seriesName, issue }: { authors: string[]; seriesName?: string | null; issue?: BookIssue | null },
): string {
  if (authors.length > 0 || !seriesName || !issue) return authors.join(', ')
  return seriesPlaceLabel(t, { seriesName, seriesIndex: null, kind: 'periodical', issue })
}
