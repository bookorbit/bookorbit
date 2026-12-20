import { i18n } from '@/i18n'
import { formatConjunctionList } from '@/i18n/formatters'

const t = i18n.global.t

/** Libraries named one by one up to this many; past it the chip gives a count and names them on hover. */
const NAMED_LIBRARIES = 2

export interface LensLibrary {
  id: number
  name: string
}

export interface LensLibrariesLabel {
  text: string
  /** Every library covered, for a label that only gives their number. */
  title: string | null
}

/**
 * The libraries a lens page covers, as its header names them. The list endpoints read an empty set
 * as every library Statistics shows, and an explicit set as those the reader can see, hidden from
 * Statistics or not; the label says "All libraries" only when the two come to the same thing.
 * Null until the reader's libraries are known.
 *
 * @param libraries The libraries the reader can see, in the sidebar's order.
 * @param hiddenFromStatistics The ones the reader hid from Statistics.
 */
export function lensLibrariesLabel(
  requested: readonly number[],
  libraries: readonly LensLibrary[],
  hiddenFromStatistics: readonly number[],
): LensLibrariesLabel | null {
  if (libraries.length === 0) return null
  const hidden = new Set(hiddenFromStatistics)
  const shown = libraries.filter((library) => !hidden.has(library.id))
  const wanted = new Set(requested)
  const covered = requested.length === 0 ? shown : libraries.filter((library) => wanted.has(library.id))

  if (covered.length === 0) return { text: t('statistics.lens.libraries.none'), title: null }
  const coveredIds = new Set(covered.map((library) => library.id))
  if (covered.length === shown.length && shown.every((library) => coveredIds.has(library.id))) {
    return { text: t('statistics.lens.libraries.all'), title: null }
  }
  const names = formatConjunctionList(covered.map((library) => library.name))
  if (covered.length <= NAMED_LIBRARIES) return { text: names, title: null }
  return { text: t('statistics.lens.libraries.count', { count: covered.length }), title: names }
}
