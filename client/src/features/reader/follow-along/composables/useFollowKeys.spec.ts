import { describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { createFollowKeys } from './useFollowKeys'

function setup(active = true) {
  const actions = { toggle: vi.fn<() => void>(), stepSentence: vi.fn<(direction: -1 | 1) => void>(), changeSpeed: vi.fn<(by: number) => void>() }
  const handleKey = createFollowKeys({ isActive: ref(active), ...actions })
  function press(key: string, init: KeyboardEventInit = {}, on: Element = document.body) {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
    let taken = false
    on.addEventListener('keydown', () => (taken = handleKey(event)), { once: true })
    on.dispatchEvent(event)
    return { taken, prevented: event.defaultPrevented }
  }
  return { ...actions, press }
}

describe('createFollowKeys', () => {
  it('drives the voice and leaves the page keys alone', () => {
    const { press, toggle, stepSentence, changeSpeed } = setup()
    expect(press(' ')).toEqual({ taken: true, prevented: true })
    press(',')
    press('.')
    press('=')
    press('-')
    expect(toggle).toHaveBeenCalledOnce()
    expect(stepSentence.mock.calls).toEqual([[-1], [1]])
    expect(changeSpeed.mock.calls).toEqual([[0.25], [-0.25]])
    for (const key of ['ArrowRight', 'PageDown', 'Home', 'b']) expect(press(key).taken).toBe(false)
  })

  it('takes nothing while no voice was heard, nor a key held with another', () => {
    expect(setup(false).press(' ').taken).toBe(false)
    const { press, toggle, changeSpeed } = setup()
    expect(press('-', { ctrlKey: true }).taken).toBe(false)
    expect(press('=', { metaKey: true }).taken).toBe(false)
    expect(press(' ', { shiftKey: true }).taken).toBe(false)
    expect([toggle.mock.calls, changeSpeed.mock.calls]).toEqual([[], []])
  })

  it('leaves Space to a focused button, and keeps it from turning the page', () => {
    const { press, toggle } = setup()
    const button = document.createElement('button')
    document.body.append(button)
    expect(press(' ', {}, button)).toEqual({ taken: true, prevented: false })
    expect(toggle).not.toHaveBeenCalled()
  })
})
