import { onBeforeUpdate, onUpdated, type Ref } from 'vue'

function scrollerOf(element: HTMLElement): HTMLElement | null {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(parent).overflowY)) return parent
  }
  return null
}

const topOf = (element: Element) => element.getBoundingClientRect().top

/**
 * Keeps the row somebody reads where it is while others arrive above it. As long as the start of
 * the list is in view, new rows push it down and are seen. Not left to the browser, because Safari
 * does not do it: set `overflow-anchor: none` on the list, or others correct it twice.
 */
export function useSteadyList(list: Ref<HTMLElement | null>): void {
  let scroller: HTMLElement | null = null
  let rows: { element: Element; top: number }[] = []

  onBeforeUpdate(() => {
    rows = []
    scroller = list.value && scrollerOf(list.value)
    if (!list.value || !scroller) return
    const edge = topOf(scroller)
    if (topOf(list.value) >= edge) return
    // Several, because the first one may leave the list.
    for (const element of list.value.children) {
      const { top, bottom } = element.getBoundingClientRect()
      if (bottom > edge) rows.push({ element, top })
      if (rows.length === 10) break
    }
  })

  onUpdated(() => {
    const row = rows.find(({ element }) => element.isConnected)
    if (!scroller || !row) return
    const moved = topOf(row.element) - row.top
    if (moved !== 0) scroller.scrollTo({ top: scroller.scrollTop + moved, behavior: 'instant' })
  })
}
