import type { LocationQuery, LocationQueryValue } from 'vue-router'
import {
  STATISTICS_BOOKS_JUMP_BUCKETS_ROUTE,
  STATISTICS_BOOKS_QUERY_ROUTE,
  STATISTICS_LENS_PARAM,
  STATISTICS_LIBRARY_IDS_PARAM,
  formatStatisticsLens,
  parseStatisticsLens,
  type BookListingRef,
  type StatisticsLens,
} from '@bookorbit/types'

/** What the books page's address names: one lens over a set of libraries. */
export interface StatisticsLensAddress {
  lens: StatisticsLens
  /** Libraries asked for, ascending and without repeats; empty means every library Statistics shows. */
  libraryIds: number[]
}

const LIBRARY_ID = /^[1-9][0-9]{0,9}$/
const MAX_LIBRARY_ID = 2_147_483_647

type QueryValue = LocationQueryValue | LocationQueryValue[] | undefined

/**
 * The library ids of the address: comma-joined as cards write them (`1,2`), or repeated. Null when a
 * part is not a library id, so a mangled address is reported rather than silently widened.
 */
export function parseLensLibraryIds(value: QueryValue): number[] | null {
  const texts = (Array.isArray(value) ? value : [value]).flatMap((text) => (typeof text === 'string' ? text.split(',') : []))
  const ids = new Set<number>()
  for (const text of texts) {
    const part = text.trim()
    if (part === '') continue
    if (!LIBRARY_ID.test(part)) return null
    const id = Number(part)
    if (id > MAX_LIBRARY_ID) return null
    ids.add(id)
  }
  return [...ids].sort((a, b) => a - b)
}

/** The lens and libraries an address names, or null when either does not parse. */
export function parseLensAddress(query: LocationQuery): StatisticsLensAddress | null {
  const lens = parseStatisticsLens(query[STATISTICS_LENS_PARAM])
  if (!lens) return null
  const libraryIds = parseLensLibraryIds(query[STATISTICS_LIBRARY_IDS_PARAM])
  return libraryIds ? { lens, libraryIds } : null
}

/** The list endpoints' query string: the lens, then each library as its own `libraryIds`. */
export function lensQueryString(address: StatisticsLensAddress): string {
  const params = new URLSearchParams({ [STATISTICS_LENS_PARAM]: formatStatisticsLens(address.lens) })
  for (const id of address.libraryIds) params.append(STATISTICS_LIBRARY_IDS_PARAM, String(id))
  return params.toString()
}

export function lensBooksEndpoint(address: StatisticsLensAddress): string {
  return `/api/v1/statistics/${STATISTICS_BOOKS_QUERY_ROUTE}?${lensQueryString(address)}`
}

export function lensJumpBucketsEndpoint(address: StatisticsLensAddress): string {
  return `/api/v1/statistics/${STATISTICS_BOOKS_JUMP_BUCKETS_ROUTE}?${lensQueryString(address)}`
}

/** The same address as a listing, for a request that acts on every book the page shows. */
export function lensListing(address: StatisticsLensAddress): BookListingRef {
  return { kind: 'statistics', lens: formatStatisticsLens(address.lens), libraryIds: address.libraryIds }
}
