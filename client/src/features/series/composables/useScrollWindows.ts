import { useEventListener, useResizeObserver } from '@vueuse/core'
import { inject, onBeforeUnmount, onMounted, onScopeDispose, provide, readonly, ref, type InjectionKey, type Ref } from 'vue'

/** The visible part of the scrolling page, in viewport pixels. */
export type ScrollViewport = { top: number; bottom: number }
type Measure = (viewport: ScrollViewport) => void

export const SCROLL_WINDOWS_KEY: InjectionKey<{
  register: (measure: Measure) => () => void
  scroller: Readonly<Ref<HTMLElement | null>>
  scrolling: Readonly<Ref<boolean>>
}> = Symbol('scroll-windows')

const SCROLL_SETTLE_MS = 150

/**
 * One scroll listener for any number of long lists on a page. Each list learns where the visible
 * part is whenever it may have moved: on scrolling, on resizing, and when something above it grew.
 */
export function provideScrollWindows(scroller: Ref<HTMLElement | null>, content: Ref<HTMLElement | null>) {
  const measures = new Set<Measure>()
  const scrolling = ref(false)
  let frame = 0
  let settled: ReturnType<typeof setTimeout> | undefined

  function viewport(): ScrollViewport | null {
    const element = scroller.value
    // A kept-alive page that is not shown has no size, and nothing on it is in view.
    if (!element?.isConnected || element.clientHeight === 0) return null
    const { top } = element.getBoundingClientRect()
    return { top, bottom: top + element.clientHeight }
  }

  function measureNow() {
    frame = 0
    const visible = viewport()
    if (visible) for (const measure of measures) measure(visible)
  }

  function measureSoon() {
    if (!frame) frame = requestAnimationFrame(measureNow)
  }

  function handleScroll() {
    measureSoon()
    scrolling.value = true
    clearTimeout(settled)
    settled = setTimeout(() => {
      scrolling.value = false
    }, SCROLL_SETTLE_MS)
  }

  useEventListener(scroller, 'scroll', handleScroll, { passive: true })
  useResizeObserver(scroller, measureSoon)
  useResizeObserver(content, measureSoon)
  onScopeDispose(() => {
    cancelAnimationFrame(frame)
    clearTimeout(settled)
  })

  function register(measure: Measure) {
    measures.add(measure)
    const visible = viewport()
    if (visible) measure(visible)
    return () => measures.delete(measure)
  }

  provide(SCROLL_WINDOWS_KEY, { register, scroller, scrolling: readonly(scrolling) })
  return { measureSoon }
}

/** Calls `measure` with the visible part of the page now and whenever it moves. */
export function useScrollWindow(measure: Measure) {
  const windows = inject(SCROLL_WINDOWS_KEY, null)
  let stop: (() => void) | null = null
  onMounted(() => {
    stop = windows?.register(measure) ?? null
  })
  onBeforeUnmount(() => stop?.())
}

/** Whether the page is moving. Covers pass under a resting pointer then, and should not answer it. */
export function useScrolling(): Readonly<Ref<boolean>> {
  return inject(SCROLL_WINDOWS_KEY, null)?.scrolling ?? ref(false)
}
