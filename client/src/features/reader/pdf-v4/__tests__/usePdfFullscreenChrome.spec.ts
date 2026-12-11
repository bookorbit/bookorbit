import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent, h, ref, type Ref } from 'vue'
import { usePdfFullscreenChrome } from '../composables/usePdfFullscreenChrome'

function mountChrome(fullscreen: Ref<boolean>, openUi: Ref<boolean>) {
  let chrome!: ReturnType<typeof usePdfFullscreenChrome>
  const wrapper = mount(
    defineComponent({
      setup() {
        chrome = usePdfFullscreenChrome(fullscreen, openUi)
        return () => h('div')
      },
    }),
  )
  return { chrome, wrapper }
}

describe('usePdfFullscreenChrome', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('auto-hides only in fullscreen and keeps a session pin', async () => {
    vi.useFakeTimers()
    const fullscreen = ref(false)
    const openUi = ref(false)
    let chrome!: ReturnType<typeof usePdfFullscreenChrome>
    const wrapper = mount(
      defineComponent({
        setup() {
          chrome = usePdfFullscreenChrome(fullscreen, openUi)
          return () => h('div')
        },
      }),
    )

    await vi.advanceTimersByTimeAsync(3000)
    expect(chrome.visible.value).toBe(true)

    fullscreen.value = true
    await vi.runAllTicks()
    await vi.advanceTimersByTimeAsync(2500)
    expect(chrome.visible.value).toBe(false)

    chrome.reveal()
    chrome.togglePinned()
    await vi.advanceTimersByTimeAsync(3000)
    expect(chrome.visible.value).toBe(true)

    fullscreen.value = false
    await vi.runAllTicks()
    expect(chrome.pinned.value).toBe(true)

    fullscreen.value = true
    await vi.runAllTicks()
    await vi.advanceTimersByTimeAsync(3000)
    expect(chrome.visible.value).toBe(true)

    chrome.togglePinned()
    await vi.advanceTimersByTimeAsync(2500)
    expect(chrome.visible.value).toBe(false)
    wrapper.unmount()
  })

  describe('the top zone', () => {
    async function hiddenInFullscreen() {
      vi.useFakeTimers()
      const fullscreen = ref(false)
      const openUi = ref(false)
      const mounted = mountChrome(fullscreen, openUi)
      fullscreen.value = true
      await vi.advanceTimersByTimeAsync(2500)
      expect(mounted.chrome.visible.value).toBe(false)
      return { ...mounted, fullscreen, openUi }
    }

    it('reveals from the top zone only', async () => {
      const { chrome, wrapper } = await hiddenInFullscreen()

      chrome.revealFromTop(81)
      expect(chrome.visible.value).toBe(false)
      chrome.revealFromTop(80)
      expect(chrome.visible.value).toBe(true)
      wrapper.unmount()
    })

    it('does not hide while the pointer is in the top zone, and hides 2.5 s after it leaves', async () => {
      const { chrome, wrapper } = await hiddenInFullscreen()

      chrome.trackPointer(10)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(chrome.visible.value).toBe(true)

      chrome.trackPointer(300)
      await vi.advanceTimersByTimeAsync(2499)
      expect(chrome.visible.value).toBe(true)
      await vi.advanceTimersByTimeAsync(1)
      expect(chrome.visible.value).toBe(false)
      wrapper.unmount()
    })

    it('does not reveal for a pointer outside the top zone', async () => {
      const { chrome, wrapper } = await hiddenInFullscreen()

      chrome.trackPointer(300)
      await vi.advanceTimersByTimeAsync(0)

      expect(chrome.visible.value).toBe(false)
      wrapper.unmount()
    })

    it('drops the pointer position when fullscreen changes', async () => {
      vi.useFakeTimers()
      const fullscreen = ref(false)
      const { chrome, wrapper } = mountChrome(fullscreen, ref(false))
      chrome.trackPointer(10)

      fullscreen.value = true
      await vi.advanceTimersByTimeAsync(2500)

      expect(chrome.visible.value).toBe(false)
      wrapper.unmount()
    })

    it('still keeps a pinned toolbar and open UI up with the pointer elsewhere', async () => {
      const { chrome, wrapper, openUi } = await hiddenInFullscreen()

      openUi.value = true
      await vi.advanceTimersByTimeAsync(10_000)
      expect(chrome.visible.value).toBe(true)

      openUi.value = false
      await vi.advanceTimersByTimeAsync(2500)
      expect(chrome.visible.value).toBe(false)
      wrapper.unmount()
    })
  })
})
