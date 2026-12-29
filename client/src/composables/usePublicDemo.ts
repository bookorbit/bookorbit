import { computed } from 'vue'
import { useAuth } from '@/features/auth/composables/useAuth'

/**
 * This session is a public demo visitor (a shared account signed in on a PUBLIC_DEMO server): it browses,
 * reads and listens, but never downloads, changes settings or manages anything. The server enforces it;
 * this keeps the web app from offering more. Admins and other accounts on a demo server see the full app.
 */
export function isPublicDemo(): boolean {
  return useAuth().user.value?.publicDemo === true
}

export function usePublicDemo() {
  return { publicDemo: computed(isPublicDemo) }
}
