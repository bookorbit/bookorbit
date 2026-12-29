import type { CardInfoMode, DiscoverSuggestion, GridCardLabelField } from '@bookorbit/types'
import { formatList } from '@/i18n/formatters'
import { seriesNameWithPosition } from '@/features/series/lib/series-unit-label'

type Translate = (key: string, values?: Record<string, unknown>) => string

/** How a Discover card shows its book: the Appearance settings library grids use, or the dashboard's hover. */
export interface DiscoveryCardInfo {
  mode: CardInfoMode
  primary: GridCardLabelField
  secondary: GridCardLabelField
}

export const HOVER_CARD_INFO: DiscoveryCardInfo = { mode: 'hover-overlay', primary: 'hidden', secondary: 'hidden' }

/** A suggestion's text for one of the library grid's label choices; empty when it has none. */
export function discoveryCardLabel(
  t: Translate,
  item: Pick<DiscoverSuggestion, 'title' | 'authors' | 'seriesName' | 'seriesIndex'>,
  field: GridCardLabelField,
) {
  const series = item.seriesName?.trim()
  switch (field) {
    case 'book-title':
      return item.title
    case 'author':
      return formatList(item.authors)
    case 'series-title':
      return series ?? ''
    case 'series-title-position':
      return series ? seriesNameWithPosition(t, series, item.seriesIndex, null) : ''
    case 'hidden':
      return ''
  }
}
