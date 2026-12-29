import { ref, watch } from 'vue'
import { Permission } from '@bookorbit/types'
import { usePermissions } from '@/features/auth/composables/usePermissions'
import { api } from '@/lib/api'

export function useDatabaseCollationWarning() {
  const { hasPermission } = usePermissions()
  const mismatch = ref(false)

  watch(
    () => hasPermission(Permission.ManageAppSettings),
    async (allowed, _, onCleanup) => {
      mismatch.value = false
      if (!allowed) return

      const controller = new AbortController()
      onCleanup(() => controller.abort())
      try {
        const response = await api('/api/v1/health/collation-mismatch', { signal: controller.signal })
        if (response.ok && (await response.json()) === true && !controller.signal.aborted) mismatch.value = true
      } catch {
        // A missing or unavailable diagnostic is not evidence of a mismatch.
      }
    },
    { immediate: true },
  )

  return mismatch
}
