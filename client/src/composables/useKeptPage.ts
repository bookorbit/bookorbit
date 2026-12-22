import { onActivated, onDeactivated, ref, watch } from 'vue'
import { onBeforeRouteLeave, useRoute } from 'vue-router'

/** Which history entry is on screen. The same address opened again is another entry. */
function historyEntry(): unknown {
  return window.history.state?.position
}

function shell() {
  return document.querySelector<HTMLElement>('.app-shell-scroll')
}

/**
 * For a page kept alive that scrolls in the shell rather than in a container of its own. Going back
 * to it finds it as it was left, at the same spot. Opening it again, from the sidebar or a link, is
 * a new visit: `visit` counts those, so the page can start over as it did before it was kept.
 */
export function useKeptPage() {
  const route = useRoute()
  const name = route.name
  const visit = ref(0)
  let shown = true
  let entry = historyEntry()
  let top = 0

  watch(
    () => route.fullPath,
    () => {
      if (shown && route.name === name) entry = historyEntry()
    },
    { flush: 'sync' },
  )

  onBeforeRouteLeave(() => {
    top = shell()?.scrollTop ?? 0
  })
  onDeactivated(() => {
    shown = false
  })
  onActivated(() => {
    if (shown) return
    shown = true
    if (historyEntry() === entry) shell()?.scrollTo({ top, behavior: 'instant' })
    else {
      entry = historyEntry()
      visit.value++
    }
  })

  return { visit }
}
