import { effectScope, ref } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useShellGlowAnchor } from '../useShellGlowAnchor'

const resizeCallbacks: Array<() => void> = []

vi.mock('@vueuse/core', () => ({
  useResizeObserver: vi.fn<(target: unknown, callback: () => void) => void>((_target, callback) => {
    resizeCallbacks.push(callback)
  }),
}))

function glowAt(box: { left: number; top: number; width: number }) {
  const element = document.createElement('div')
  element.getBoundingClientRect = () => ({
    ...box,
    right: box.left + box.width,
    bottom: box.top,
    height: 0,
    x: box.left,
    y: box.top,
    toJSON: () => box,
  })
  return element
}

describe('useShellGlowAnchor', () => {
  afterEach(() => {
    resizeCallbacks.length = 0
  })

  it('publishes the centre, top and width of the glow on <html>, and clears them when disposed', () => {
    const root = document.documentElement
    const scope = effectScope()
    const glow = ref<HTMLElement | null>(glowAt({ left: 244, top: 8, width: 1196 }))
    scope.run(() => useShellGlowAnchor(glow))

    resizeCallbacks[0]!()
    expect(root.style.getPropertyValue('--glow-cx')).toBe('842px')
    expect(root.style.getPropertyValue('--glow-cy')).toBe('8px')
    expect(root.style.getPropertyValue('--glow-cw')).toBe('1196px')

    glow.value = glowAt({ left: 0, top: 0, width: 390 })
    resizeCallbacks[0]!()
    expect(root.style.getPropertyValue('--glow-cx')).toBe('195px')

    scope.stop()
    expect(root.style.getPropertyValue('--glow-cx')).toBe('')
    expect(root.style.getPropertyValue('--glow-cw')).toBe('')
  })
})
