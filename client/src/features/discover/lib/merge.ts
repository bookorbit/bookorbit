import { DISCOVERY_SOURCES, combineDiscoveryScores, type DiscoverSuggestion } from '@bookorbit/types'
import { discoveryRatingSource, discoverySiteRatings } from './sources'

function sourceRank(source: string) {
  const index = (DISCOVERY_SOURCES as readonly string[]).indexOf(source)
  return index < 0 ? DISCOVERY_SOURCES.length : index
}

/**
 * One work found again on a later page, usually by the other site. Details come from the site the
 * server prefers, as they would had both answers arrived together.
 */
function mergeSuggestion(earlier: DiscoverSuggestion, later: DiscoverSuggestion): DiscoverSuggestion {
  // A refreshed catalog can correct a cover or release date. The same seeds add no new votes.
  if (
    earlier.links.length === 1 &&
    later.links.length === 1 &&
    earlier.links[0]?.source === later.links[0]?.source &&
    earlier.reasons.length > 0 &&
    earlier.reasons.length === later.reasons.length &&
    earlier.reasons.every((reason, index) => reason.bookId === later.reasons[index]?.bookId)
  ) {
    return later
  }
  const [primary, secondary] =
    sourceRank(later.links[0]?.source ?? '') < sourceRank(earlier.links[0]?.source ?? '') ? [later, earlier] : [earlier, later]
  const links = [...earlier.links, ...later.links.filter((link) => !earlier.links.some((known) => known.source === link.source))].sort(
    (a, b) => sourceRank(a.source) - sourceRank(b.source),
  )
  const reasons = [...earlier.reasons, ...later.reasons.filter((reason) => !earlier.reasons.some((known) => known.bookId === reason.bookId))]
  const sourceScores: DiscoverSuggestion['sourceScores'] = {}
  for (const source of DISCOVERY_SOURCES) {
    const parts = [earlier.sourceScores?.[source], later.sourceScores?.[source]].filter((value) => value !== undefined)
    if (parts.length) sourceScores[source] = combineDiscoveryScores(source, parts)
  }
  const rated = primary.rating !== undefined ? primary : secondary
  const siteRatings = [...discoverySiteRatings(primary), ...discoverySiteRatings(secondary)]
  const ratings = DISCOVERY_SOURCES.flatMap((source) => siteRatings.find((entry) => entry.source === source) ?? [])
  return {
    ...primary,
    coverUrl: primary.coverUrl ?? secondary.coverUrl,
    coverShape: primary.coverUrl ? primary.coverShape : secondary.coverShape,
    narrators: primary.narrators.length ? primary.narrators : secondary.narrators,
    description: primary.description ?? secondary.description,
    durationSeconds: primary.durationSeconds ?? secondary.durationSeconds,
    rating: rated.rating,
    ratingCount: rated.ratingCount,
    ratingSource: rated.rating === undefined ? undefined : discoveryRatingSource(rated),
    ratings: ratings.length ? ratings : undefined,
    links,
    reasons,
    sourceScores,
    score: Object.values(sourceScores).reduce((sum, value) => sum + value, 0),
  }
}

/** Adds a page to the list so far, best first. */
export function mergePages(previous: DiscoverSuggestion[], page: DiscoverSuggestion[]) {
  const works = new Map(previous.map((item) => [item.workKey, item]))
  for (const item of page) {
    const existing = works.get(item.workKey)
    works.set(item.workKey, existing ? mergeSuggestion(existing, item) : item)
  }
  return [...works.values()].sort((a, b) => b.score - a.score)
}
