import { inject, onBeforeUnmount, onMounted, ref, type Ref } from 'vue'
import { SCROLL_WINDOWS_KEY } from './useScrollWindows'

/** Turns true once the element comes near the visible part of its scrolling page, and stays so. */
export function useSeenOnce(element: Ref<HTMLElement | null>): Ref<boolean> {
  const seen = ref(false)
  const scroller = inject(SCROLL_WINDOWS_KEY, null)?.scroller
  let observer: IntersectionObserver | null = null

  onMounted(() => {
    if (!element.value || typeof IntersectionObserver === 'undefined') {
      seen.value = true
      return
    }
    observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return
        seen.value = true
        observer?.disconnect()
      },
      { root: scroller?.value ?? null, rootMargin: '400px 0px' },
    )
    observer.observe(element.value)
  })
  onBeforeUnmount(() => observer?.disconnect())

  return seen
}
