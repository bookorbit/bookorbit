import type { BookCard, SeriesKind } from '@bookorbit/types'
import type { LocationQueryRaw, RouteLocationRaw } from 'vue-router'

/** A magazine has a page of its own; a kind no server sent means a book series. */
export function seriesLocation(seriesId: number, kind?: SeriesKind | null, query?: LocationQueryRaw): RouteLocationRaw {
  return { name: kind === 'periodical' ? 'magazine-detail' : 'series-detail', params: { seriesId }, ...(query ? { query } : {}) }
}

/** The kind of the series a card names as its own, which decides the page that name opens. */
export function bookSeriesKind(book: Pick<BookCard, 'seriesId' | 'seriesMemberships' | 'collapsedSeries'>): SeriesKind | null {
  return book.collapsedSeries?.kind ?? book.seriesMemberships?.find((membership) => membership.seriesId === book.seriesId)?.kind ?? null
}
