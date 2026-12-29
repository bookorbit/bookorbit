import { ref, watch, type Ref } from 'vue'
import { DEFAULT_LOCALE, type Locale } from '@bookorbit/types'

import { loadLocaleMessages } from '@/i18n'

/** Follows `locale` once its texts are there, so a preview is never half in one language. */
export function useShownLocale(locale: () => Locale): Ref<Locale> {
  const shown = ref<Locale>(DEFAULT_LOCALE)
  watch(
    locale,
    async (next) => {
      const loaded = await loadLocaleMessages(next).then(
        () => true,
        () => false,
      )
      if (loaded && next === locale()) shown.value = next
    },
    { immediate: true },
  )
  return shown
}
