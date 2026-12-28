import { computed, type Ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { formatNumber } from '@/i18n/formatters'
import type { NamesContent } from './useNamesList'

/** What the line under the list says: which rows these are, of how many, and why these. */
export function useNamesFoot(content: Readonly<Ref<NamesContent | null>>, short: Readonly<Ref<boolean>>) {
  const { t } = useI18n()

  return computed(() => {
    const shown = content.value
    if (!shown) return ''
    if (shown.shape === 'same') return t('tools.names.foot.groups', { count: shown.data.total })
    const { total, page, pageSize } = shown.data
    const paged = total > pageSize
    const from = formatNumber((page - 1) * pageSize + 1)
    const to = formatNumber(Math.min(page * pageSize, total))
    if (short.value && paged) return t('tools.names.foot.short', { from, to, total: formatNumber(total) })
    const values = { count: total, from, to, search: shown.search }
    const size = paged ? 'page' : 'whole'
    if (shown.shape === 'rows') {
      const why = shown.search ? 'match' : shown.filter
      return t(`tools.names.foot.${why}.${size}.${shown.kind}`, values)
    }
    return t(`tools.names.foot.${shown.shape}.${size}`, values)
  })
}
