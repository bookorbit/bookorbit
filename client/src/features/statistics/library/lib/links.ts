import type { RouteLocationRaw } from 'vue-router'
import { formatStatisticsLens, STATISTICS_LENS_PARAM, STATISTICS_LIBRARY_IDS_PARAM, type StatisticsLens } from '@bookorbit/types'
import { drillDownLibraryQuery } from '../../lib/chart-drill-down'

/** The page that lists the books behind a clicked number. */
export const STATISTICS_BOOKS_ROUTE_NAME = 'statistics-books'

/**
 * The books behind a count: `/statistics/books?lens=<lens>&libraryIds=1,2`. The libraries are the
 * ones the card's answer says it counted, so the list covers exactly the books behind the number.
 */
export function lensLink(lens: StatisticsLens, libraryIds: readonly number[]): RouteLocationRaw {
  return {
    name: STATISTICS_BOOKS_ROUTE_NAME,
    query: { [STATISTICS_LENS_PARAM]: formatStatisticsLens(lens), [STATISTICS_LIBRARY_IDS_PARAM]: libraryIds.join(',') },
  }
}

/** The same lens counted in one library. */
export function libraryLensLink(lens: StatisticsLens, libraryId: number): RouteLocationRaw {
  return lensLink(lens, [libraryId])
}

export function genreLink(genreId: number, libraryIds: readonly number[]): RouteLocationRaw {
  return { name: 'genre-detail', params: { id: genreId }, query: drillDownLibraryQuery(libraryIds) }
}

export function genresLink(libraryIds: readonly number[]): RouteLocationRaw {
  return { name: 'genres', query: drillDownLibraryQuery(libraryIds) }
}

export function authorLink(authorId: number, libraryIds: readonly number[]): RouteLocationRaw {
  return { name: 'author-detail', params: { id: authorId }, query: drillDownLibraryQuery(libraryIds) }
}

export function seriesLink(seriesId: number, libraryIds: readonly number[]): RouteLocationRaw {
  return { name: 'series-detail', params: { seriesId }, query: drillDownLibraryQuery(libraryIds) }
}

/** The Series page showing only series with gaps, the set the series card counts. */
export function seriesGapsLink(libraryIds: readonly number[]): RouteLocationRaw {
  return { name: 'series', query: { ...drillDownLibraryQuery(libraryIds), completionStatus: 'has_gaps' } }
}

export function bookLink(bookId: number): RouteLocationRaw {
  return { name: 'book-detail', params: { bookId } }
}

/** A library's own page, which lists every book in it. */
export function libraryLink(libraryId: number): RouteLocationRaw {
  return { name: 'library', params: { id: libraryId } }
}
