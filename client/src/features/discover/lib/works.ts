import type { DiscoverSuggestion, DiscoveryWork } from '@bookorbit/types'

/** What the server keeps of a suggestion on the reader's Saved and Hidden lists. */
export function toWork(item: DiscoveryWork | DiscoverSuggestion): DiscoveryWork {
  const { workKey, title, authors, coverUrl, coverShape, links, seriesName, seriesIndex } = item
  return {
    workKey,
    title,
    authors,
    coverUrl,
    coverShape,
    links: links.map(({ source, id, url }) => ({ source, id, url })),
    ...(seriesName ? { seriesName } : {}),
    ...(seriesIndex ? { seriesIndex } : {}),
  }
}

/** A loose spelling of a name, so a mute takes effect on this page before the server applies its own. */
export function nameKey(name: string) {
  return name
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

/** A kept book in the shape every Discover card and sheet takes; it has no reasons or ranking of its own. */
export function asSuggestion(work: DiscoveryWork, saved = false): DiscoverSuggestion {
  return { ...work, narrators: [], reasons: [], score: 0, sourceScores: {}, ...(saved ? { saved: true } : {}) }
}
