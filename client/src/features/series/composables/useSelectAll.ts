import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { formatNumber } from '@/i18n/formatters'
import type { IssueDatesModel } from './useIssueDates'

/** The box that selects every issue of the shown list, or none again once some are selected. */
export function useSelectAll({ selectedCount, total }: Pick<IssueDatesModel, 'selectedCount' | 'total'>) {
  const { t } = useI18n()
  const state = computed(() => {
    if (selectedCount.value === 0) return false
    return selectedCount.value === total.value ? true : 'mixed'
  })
  const label = computed(() =>
    selectedCount.value > 0 ? t('magazines.dates.table.clear') : t('magazines.dates.table.selectAll', { count: formatNumber(total.value) }),
  )
  return { state, label }
}
