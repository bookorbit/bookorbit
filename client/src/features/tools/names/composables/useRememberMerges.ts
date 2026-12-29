import { ref, watch, type Ref } from 'vue'
import { fetchNameRules } from '../../api/names'
import type { NamesContent } from './useNamesList'

/** Whether merges are remembered by default. Dialogs start from it, and the list of merges changes it. */
export function useRememberMerges(allowed: Readonly<Ref<boolean>>, content: Readonly<Ref<NamesContent | null>>) {
  const remembers = ref(true)

  watch(
    allowed,
    async (may) => {
      if (!may) return
      try {
        remembers.value = (await fetchNameRules({ page: 1, pageSize: 1 })).rememberMerges
      } catch {
        // The switch in each dialog still says what happens, so its starting point can stay as it was.
      }
    },
    { immediate: true },
  )
  watch(content, (shown) => {
    if (shown?.shape === 'merges') remembers.value = shown.data.rememberMerges
  })

  return remembers
}
