import { STATISTICS_LENS_PARAM, formatStatisticsLens, type EntityType, type NameId } from '@bookorbit/types'
import type { RouteLocationRaw } from 'vue-router'

/** Where all books of a name are listed. A language has no page that counts its books the same way. */
export function nameBooksRoute(kind: EntityType, id: NameId): RouteLocationRaw | null {
  switch (kind) {
    case 'author':
      return { name: 'author-detail', params: { id } }
    case 'genre':
      return { name: 'genre-detail', params: { id } }
    case 'tag':
      return { name: 'tag-detail', params: { id } }
    case 'series':
      return { name: 'series-detail', params: { seriesId: id } }
    case 'narrator':
      return { name: 'statistics-books', query: { [STATISTICS_LENS_PARAM]: formatStatisticsLens({ kind: 'narrator', narratorId: Number(id) }) } }
    case 'publisher':
      return { name: 'statistics-books', query: { [STATISTICS_LENS_PARAM]: formatStatisticsLens({ kind: 'publisher', name: String(id) }) } }
    case 'language':
      return null
  }
}
