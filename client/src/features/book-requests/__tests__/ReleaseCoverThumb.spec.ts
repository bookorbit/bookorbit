import { flushPromises, mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import ReleaseCoverThumb from '../components/ReleaseCoverThumb.vue'

const SRC = '/api/v1/admin/book-requests/7/releases/cover?indexerId=1&releaseGuid=g1'

let mounted: VueWrapper | null = null

function render() {
  mounted = mount(ReleaseCoverThumb, { props: { src: SRC, title: 'Jurassic Park' }, attachTo: document.body })
  return mounted
}

function peek() {
  return document.body.querySelector<HTMLElement>('[data-cover-peek]')
}

async function hover(wrapper: VueWrapper, pointerType: string) {
  wrapper.get('[data-cover-open]').element.dispatchEvent(new PointerEvent('pointerenter', { pointerType, bubbles: false }))
  await vi.advanceTimersByTimeAsync(300)
  await flushPromises()
}

beforeEach(() => vi.useFakeTimers())

afterEach(() => {
  mounted?.unmount()
  mounted = null
  vi.useRealTimers()
})

describe('ReleaseCoverThumb', () => {
  it('shows the thumbnail it already loaded, larger, once a mouse rests on it', async () => {
    const wrapper = render()
    expect(peek()).toBeNull()

    await hover(wrapper, 'mouse')

    expect(peek()?.querySelector('img')?.getAttribute('src')).toBe(SRC)
    expect(peek()?.textContent).toContain('Click for full size')
  })

  /** A tap is a click on a touch screen; a glance that opened under the finger would cover the list. */
  it('opens no glance for a touch', async () => {
    const wrapper = render()
    await hover(wrapper, 'touch')

    expect(peek()).toBeNull()
  })

  it('opens the glance for keyboard focus too', async () => {
    const wrapper = render()
    ;(wrapper.get('[data-cover-open]').element as HTMLButtonElement).focus()
    await vi.advanceTimersByTimeAsync(300)
    await flushPromises()

    expect(peek()).not.toBeNull()
  })

  it('asks for the full-size cover on click, and names the release it belongs to', async () => {
    const wrapper = render()
    const button = wrapper.get('[data-cover-open]')

    expect(button.attributes('aria-label')).toBe('Show the cover of Jurassic Park larger')
    await button.trigger('click')
    expect(wrapper.emitted('open')).toHaveLength(1)
  })

  it('says so when the thumbnail will not load, so the row can fall back to its placeholder', async () => {
    const wrapper = render()
    await wrapper.get('[data-cover-open] img').trigger('error')

    expect(wrapper.emitted('error')).toHaveLength(1)
  })
})
