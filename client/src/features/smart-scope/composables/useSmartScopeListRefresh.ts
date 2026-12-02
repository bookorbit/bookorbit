import { onActivated, onDeactivated, watch, type Ref } from 'vue'
import type { SmartScope } from '@bookorbit/types'

/** Saving and going straight back beats the new count by a moment; a count this late still belongs to that edit. */
const RETURN_SETTLE_MS = 3_000

/**
 * Reloads a kept-alive scope page whose count moved while the reader was elsewhere, such as editing
 * one of its books until it no longer matches. While the reader is on the page the list stays as it
 * is: marking a book read must not pull the next card out from under the pointer.
 */
export function useSmartScopeListRefresh(scope: Ref<SmartScope | undefined>, reload: () => void): void {
  let away = false
  let movedWhileAway = false
  let returnedAt = -Infinity

  watch([() => scope.value?.id, () => scope.value?.bookCount], ([id, count], [previousId, previousCount]) => {
    if (id === undefined || id !== previousId || count === previousCount) return
    if (away) movedWhileAway = true
    else if (Date.now() - returnedAt < RETURN_SETTLE_MS) reload()
  })

  onDeactivated(() => {
    away = true
  })

  onActivated(() => {
    if (!away) return
    away = false
    returnedAt = Date.now()
    if (!movedWhileAway) return
    movedWhileAway = false
    reload()
  })
}
