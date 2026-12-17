import { DISCOVERY_SOURCES, type DiscoverLink, type DiscoverSuggestion, type DiscoverySource } from '@bookorbit/types'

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

/** The covers the shelf mostly shows, for its placeholders and its place on the dashboard: square only when every site gives square covers. */
export function discoveryCoverShape(sources: readonly DiscoverySource[]): DiscoverSuggestion['coverShape'] {
  return sources.some((source) => COVER_SHAPES[source] === 'portrait') ? 'portrait' : 'square'
}
