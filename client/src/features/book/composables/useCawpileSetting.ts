import { computed, ref } from 'vue'
import { useAuth } from '@/features/auth/composables/useAuth'
import { api } from '@/lib/api'

const saving = ref(false)

/** The per-account CAWPILE switch. Absent means off; turning it off keeps every saved score. */
export function useCawpileSetting() {
  const { user } = useAuth()
  const enabled = computed(() => user.value?.settings?.cawpileRatings === true)

  async function setEnabled(value: boolean): Promise<boolean> {
    if (!user.value || saving.value) return false
    if (enabled.value === value) return true

    const userId = user.value.id
    saving.value = true
    try {
      const response = await api('/api/v1/users/me/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ settings: { cawpileRatings: value } }),
      })
      if (!response.ok || user.value?.id !== userId) return false
      user.value = { ...user.value, settings: { ...user.value.settings, cawpileRatings: value } }
      return true
    } catch {
      return false
    } finally {
      saving.value = false
    }
  }

  return { enabled, saving, setEnabled }
}
