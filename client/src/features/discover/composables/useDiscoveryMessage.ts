import { computed, type Ref } from 'vue'
import { useI18n } from 'vue-i18n'
import type { DiscoverResponse, DiscoverSuggestion } from '@bookorbit/types'

interface DiscoveryState {
  loading: Ref<boolean>
  cooling: Ref<boolean>
  partial: Ref<boolean>
  suggestions: Ref<DiscoverSuggestion[]>
  outcome: Ref<DiscoverResponse['outcome'] | undefined>
}

/** The one line every Discover list shows about its state, read out as a status. */
export function useDiscoveryMessage({ loading, cooling, partial, suggestions, outcome }: DiscoveryState, sourceNames: Ref<string>) {
  const { t } = useI18n()
  return computed(() => {
    if (loading.value) return t('discover.loading')
    if (cooling.value) return t('discover.cooldown')
    if (suggestions.value.length) return partial.value ? t('discover.partial') : ''
    if (outcome.value === 'unavailable') return t('discover.unavailable')
    if (outcome.value === 'noMatch') return t('discover.noMatch', { sources: sourceNames.value })
    if (outcome.value === 'allHidden' || outcome.value === 'ok') return t('discover.allHidden')
    if (outcome.value === 'allOwned') return t('discover.allOwned')
    return outcome.value === 'empty' ? t('discover.empty') : ''
  })
}
