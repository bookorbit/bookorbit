import { computed, ref, toValue, type MaybeRefOrGetter } from 'vue'
import type { AchievementCatalogueResponse } from '@bookorbit/types'
import { resetAchievements } from '../api/achievementsApi'
import { dateKeyInTimeZone, isDateKey } from '../lib/achievement-reset'

export type AchievementResetStart = 'tomorrow' | 'date'

/**
 * Starting over from tomorrow leaves the day to the server, so it is judged in the same timezone as
 * every achievement check. A chosen day may be today at the latest.
 */
export function useAchievementReset(timeZone: MaybeRefOrGetter<string>) {
  const start = ref<AchievementResetStart>('tomorrow')
  const date = ref('')
  const busy = ref(false)
  const now = ref(new Date())

  const today = computed(() => dateKeyInTimeZone(now.value, toValue(timeZone)))
  const dateValid = computed(() => isDateKey(date.value) && date.value <= today.value)
  const canSubmit = computed(() => !busy.value && (start.value === 'tomorrow' || dateValid.value))

  function prepare(): void {
    now.value = new Date()
    start.value = 'tomorrow'
    date.value = today.value
  }

  async function submit(): Promise<AchievementCatalogueResponse | null> {
    if (!canSubmit.value) return null
    busy.value = true
    try {
      return await resetAchievements(start.value === 'date' ? date.value : undefined)
    } finally {
      busy.value = false
    }
  }

  return { start, date, busy, today, dateValid, canSubmit, prepare, submit }
}
