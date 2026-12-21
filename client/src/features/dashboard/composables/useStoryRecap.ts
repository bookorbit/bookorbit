import { onScopeDispose, ref, watch } from 'vue'
import type { WhereWereWeWidgetData } from '@bookorbit/types'

import { fetchWhereWereWe } from '../api/dashboard-widget.api'
import { useWidgetData } from './useWidgetData'

const ASK_AGAIN_MS = 3_000
/** Two minutes of asking; a recap that takes longer is there on the next visit. */
const MAX_ASKS = 40

/** The story so far, asked for again while the server is still writing it. */
export function useStoryRecap() {
  const { data, loading, error, refresh } = useWidgetData<WhereWereWeWidgetData>(fetchWhereWereWe)
  const gaveUp = ref(false)
  let asks = 0
  let timer: ReturnType<typeof setTimeout> | undefined

  watch(data, (recap) => {
    clearTimeout(timer)
    if (recap?.status !== 'writing') return
    if (asks >= MAX_ASKS) {
      gaveUp.value = true
      return
    }
    asks += 1
    timer = setTimeout(() => void refresh(), ASK_AGAIN_MS)
  })
  onScopeDispose(() => clearTimeout(timer))

  return { data, loading, error, refresh, gaveUp }
}
