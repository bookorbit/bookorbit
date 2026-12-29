import type { LibraryStatsSeriesSlot } from '@bookorbit/types'

export interface SeriesDots {
  /** The first positions of the ladder, in its order: missing numbers and decimals in place, unnumbered books last. */
  dots: LibraryStatsSeriesSlot[]
  /** Positions past the ones drawn; a lower bound when the ladder itself was cut short. */
  more: number
}

/** The dots a series row draws from the card's ladder, at most `cap` of them. */
export function seriesDots(ladder: readonly LibraryStatsSeriesSlot[], cap: number): SeriesDots {
  const limit = Math.max(0, Math.floor(cap))
  return { dots: ladder.slice(0, limit), more: Math.max(0, ladder.length - limit) }
}
