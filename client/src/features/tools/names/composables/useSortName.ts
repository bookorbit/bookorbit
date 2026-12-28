import { computed, ref, watch, type Ref } from 'vue'
import { useI18n } from 'vue-i18n'
import type { NameRow } from '@bookorbit/types'
import { fetchNameDetail } from '../../api/names'

/** The sort name being edited. An author without one starts from what the name itself suggests. */
export function useSortName(row: Readonly<Ref<NameRow>>) {
  const { t } = useI18n()
  const typed = ref(row.value.sortName ?? '')
  const suggested = ref<string | null>(null)

  watch(
    () => row.value.id,
    async (id) => {
      if (row.value.sortName) return
      try {
        const { suggestedSortName } = await fetchNameDetail('author', id)
        if (row.value.id !== id || !suggestedSortName || typed.value) return
        suggested.value = suggestedSortName
        typed.value = suggestedSortName
      } catch {
        // Without a suggestion the field simply starts empty.
      }
    },
    { immediate: true },
  )

  const value = computed(() => typed.value.trim() || null)
  const changed = computed(() => value.value !== (row.value.sortName ?? null))
  const hint = computed(() => {
    if (!value.value) return ''
    const letter = value.value.charAt(0).toLocaleUpperCase()
    const place = { name: row.value.name, letter }
    return value.value === suggested.value ? t('tools.names.sortName.filledIn', place) : t('tools.names.sortName.place', place)
  })

  return { typed, value, changed, hint }
}
