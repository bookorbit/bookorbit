import { DISCOVERY_SOURCES, type DiscoverLink, type DiscoverSiteRating, type DiscoverSuggestion, type DiscoverySource } from '@bookorbit/types'

const LABEL_KEYS: Record<DiscoverySource, string> = {
  audible: 'discover.settings.audible',
  goodreads: 'discover.settings.goodreads',
}

const COVER_SHAPES: Record<DiscoverySource, DiscoverSuggestion['coverShape']> = {
  audible: 'square',
  goodreads: 'portrait',
}

export function isDiscoverySource(value: string): value is DiscoverySource {
  return (DISCOVERY_SOURCES as readonly string[]).includes(value)
}

export function sourceLabelKey(source: DiscoverySource) {
  return LABEL_KEYS[source]
}

/** Links to sites this client knows, so a newer server's site never shows a broken label. */
export function knownLinks(links: DiscoverLink[]) {
  return links.filter((link) => isDiscoverySource(link.source))
}

export function discoveryRatingSource(item: DiscoverSuggestion): DiscoverySource | undefined {
  const source = item.ratingSource ?? (item.links.length === 1 ? item.links[0]?.source : undefined)
  return source && isDiscoverySource(source) ? source : undefined
}

export function discoverySiteRatings(item: DiscoverSuggestion): DiscoverSiteRating[] {
  const listed = (item.ratings ?? []).filter((entry) => isDiscoverySource(entry.source) && Number.isFinite(entry.rating))
  if (listed.length) return listed
  const source = discoveryRatingSource(item)
  return source && item.rating && Number.isFinite(item.rating) ? [{ source, rating: item.rating, count: item.ratingCount }] : []
}

/** The covers the shelf mostly shows, for its placeholders and its place on the dashboard: square only when every site gives square covers. */
export function discoveryCoverShape(sources: readonly DiscoverySource[]): DiscoverSuggestion['coverShape'] {
  return sources.some((source) => COVER_SHAPES[source] === 'portrait') ? 'portrait' : 'square'
}
