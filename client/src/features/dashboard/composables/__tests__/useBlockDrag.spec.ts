import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { defineComponent, h, ref } from 'vue'

import { useBlockDrag } from '../useBlockDrag'

const SIZE = 100
const cancel = vi.fn<() => void>()
const pick = vi.fn<() => string | null>()
let order = ref(['a', 'b', 'c'])
let wrapper: VueWrapper

/** Blocks stacked one below the other, which jsdom cannot lay out by itself. */
const Stack = defineComponent({
  setup() {
    const root = ref<HTMLElement | null>(null)
    const { dragging, press } = useBlockDrag({ root, gap: 0, kindOf: () => 'row', reorder: (keys) => (order.value = keys), cancel })
    return () =>
      h(
        'div',
        { ref: root },
        order.value.map((key) =>
          h('div', {
            key,
            'data-block-key': key,
            'data-dragging': dragging.value === key,
            onPointerdown: (event: PointerEvent) => press(event, pick),
          }),
        ),
      )
  },
})

function pointer(type: string, y: number, pointerType = 'mouse') {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 10, clientY: y, button: 0 })
  Object.defineProperty(event, 'pointerType', { value: pointerType })
  return event
}
const down = (key: string, y: number, type = 'mouse') =>
  wrapper.get(`[data-block-key="${key}"]`).element.dispatchEvent(pointer('pointerdown', y, type))
const ghosts = () => document.body.querySelectorAll(':scope > [aria-hidden="true"]').length

async function moveTo(y: number, type = 'mouse') {
  window.dispatchEvent(pointer('pointermove', y, type))
  await flushPromises()
}

describe('useBlockDrag', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    order = ref(['a', 'b', 'c'])
    cancel.mockReset()
    pick.mockReset().mockReturnValue('a')
    vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (this: HTMLElement) {
      return [...(this.parentElement?.children ?? [])].indexOf(this) * SIZE
    })
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(SIZE)
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(SIZE)
    Object.defineProperty(document.documentElement, 'scrollTo', { configurable: true, value: vi.fn<(options: ScrollToOptions) => void>() })
    wrapper = mount(Stack, { attachTo: document.body })
  })
  afterEach(() => {
    wrapper.unmount()
    Reflect.deleteProperty(document.documentElement, 'scrollTo')
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('leaves a press that does not travel to be a click', async () => {
    down('a', 50)
    await moveTo(53)
    window.dispatchEvent(pointer('pointerup', 53))

    expect(pick).not.toHaveBeenCalled()
    expect(ghosts()).toBe(0)
  })

  it('carries a copy of the block, and the page takes the new order on the way', async () => {
    down('a', 50)
    await moveTo(60)
    expect(wrapper.get('[data-block-key="a"]').attributes('data-dragging')).toBe('true')
    expect(ghosts()).toBe(1)

    await moveTo(180)
    expect(order.value).toEqual(['b', 'a', 'c'])

    window.dispatchEvent(pointer('pointerup', 180))
    await flushPromises()
    expect(wrapper.get('[data-block-key="a"]').attributes('data-dragging')).toBe('false')
    expect(ghosts()).toBe(0)
    expect(cancel).not.toHaveBeenCalled()
  })

  it('puts everything back on Escape', async () => {
    down('a', 50)
    await moveTo(60)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()

    expect(cancel).toHaveBeenCalledTimes(1)
    expect(ghosts()).toBe(0)
  })

  it('lets a finger that moves at once scroll the page', async () => {
    down('a', 50, 'touch')
    await moveTo(90, 'touch')
    await vi.advanceTimersByTimeAsync(1_000)

    expect(pick).not.toHaveBeenCalled()
  })

  it('picks up under a finger that holds still', async () => {
    down('a', 50, 'touch')
    await vi.advanceTimersByTimeAsync(300)
    await flushPromises()

    expect(pick).toHaveBeenCalledTimes(1)
    expect(ghosts()).toBe(1)
    window.dispatchEvent(pointer('pointerup', 50, 'touch'))
  })

  it('carries nothing when there is nothing to put down', async () => {
    pick.mockReturnValue(null)
    down('a', 50)
    await moveTo(80)

    expect(ghosts()).toBe(0)
  })

  it('lets go when the page goes away', async () => {
    down('a', 50)
    await moveTo(60)
    wrapper.unmount()

    expect(ghosts()).toBe(0)
    await moveTo(300)
    expect(order.value).toEqual(['a', 'b', 'c'])
  })
})
