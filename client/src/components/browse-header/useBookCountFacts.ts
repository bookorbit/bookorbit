import { useI18n } from 'vue-i18n'
import { formatNumber } from '@/i18n/formatters'
import { entityCount, type CountableEntity } from '@/lib/entity-count'
import type { BrowseHeaderFact } from './browse-header'

/**
 * The counts that open a browse header's facts. Books count as the list shows them, with linked
 * editions folded into one, and the editions behind them follow when there are more. Pass `matching`
 * while something narrows the list and the books read "N of M" alone.
 */
export function useBookCountFacts() {
  const { t } = useI18n()

  function bookCountFacts(entity: CountableEntity | null | undefined, matching: number | null = null): BrowseHeaderFact[] {
    const total = entity ? entityCount(entity) : null
    if (total === null) return []
    if (matching !== null) {
      return [{ key: 'count', text: t('components.browseHeader.facts.booksOf', { matching: formatNumber(matching), total }) }]
    }
    const facts: BrowseHeaderFact[] = [{ key: 'count', text: t('components.browseHeader.facts.books', { count: total }) }]
    const editions = entity?.bookCount ?? 0
    if (editions > total) {
      facts.push({ key: 'editions', text: t('components.browseHeader.facts.editions', { count: editions }), hideOnPhone: true })
    }
    return facts
  }

  return { bookCountFacts }
}
