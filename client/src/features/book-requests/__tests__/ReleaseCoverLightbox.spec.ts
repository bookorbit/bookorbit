import { flushPromises, mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'

import ReleaseCoverLightbox from '../components/ReleaseCoverLightbox.vue'
import type { ReleaseCoverItem } from '../components/ReleaseCoverLightbox.vue'

function item(key: string, overrides: Partial<ReleaseCoverItem> = {}): ReleaseCoverItem {
  return {
    key,
    title: `Jurassic Park ${key}`,
    caption: 'MyAnonaMouse · Narrated by Scott Brick',
    smallSrc: `/cover?releaseGuid=${key}`,
    largeSrc: `/cover?releaseGuid=${key}&size=large`,
    ...overrides,
  }
}

const ITEMS = [item('a'), item('b'), item('c')]

let mounted: VueWrapper | null = null
/** The index the lightbox last asked for, which the parent would hand back to it. */
let shown = 0

async function render(index = 0, items = ITEMS) {
  shown = index
  mounted = mount(ReleaseCoverLightbox, {
    props: {
      open: true,
      items,
      index,
      'onUpdate:index': (next: number) => {
        shown = next
        return mounted?.setProps({ index: next })
      },
    },
    attachTo: document.body,
  })
  await flushPromises()
  return mounted
}

function dialog(): HTMLElement {
  const el = document.body.querySelector<HTMLElement>('[data-release-cover-lightbox]')
  if (!el) throw new Error('the lightbox is not open')
  return el
}

function small() {
  return dialog().querySelector<HTMLImageElement>('[data-cover-small]')!
}

function large() {
  return dialog().querySelector<HTMLImageElement>('[data-cover-large]')
}

function button(label: string) {
  return [...dialog().querySelectorAll('button')].find((entry) => entry.getAttribute('aria-label') === label)!
}

afterEach(() => {
  mounted?.unmount()
  mounted = null
})

describe('ReleaseCoverLightbox', () => {
  it('shows the thumbnail at once, then the full-size cover once it has loaded', async () => {
    await render()

    expect(small().getAttribute('src')).toBe('/cover?releaseGuid=a')
    expect(small().style.display).not.toBe('none')
    expect(large()!.getAttribute('src')).toBe('/cover?releaseGuid=a&size=large')
    expect(large()!.style.display).toBe('none')

    large()!.dispatchEvent(new Event('load'))
    await flushPromises()

    expect(large()!.style.display).not.toBe('none')
    expect(small().style.display).toBe('none')
  })

  it('keeps the thumbnail where the full-size cover never arrives', async () => {
    await render()
    large()!.dispatchEvent(new Event('error'))
    await flushPromises()

    expect(large()).toBeNull()
    expect(small().style.display).not.toBe('none')
  })

  /** A cover is never shown without saying which release it belongs to. */
  it('names the release under the cover, and where it stands in the list', async () => {
    await render(1)

    expect(dialog().textContent).toContain('Jurassic Park b')
    expect(dialog().textContent).toContain('MyAnonaMouse · Narrated by Scott Brick')
    expect(dialog().textContent).toContain('2 of 3')
  })

  it('steps through the covers with its buttons and the arrow keys, wrapping at the ends', async () => {
    await render(0)

    button('Next cover').click()
    await flushPromises()
    expect(shown).toBe(1)
    expect(small().getAttribute('src')).toBe('/cover?releaseGuid=b')

    dialog().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    await flushPromises()
    expect(shown).toBe(2)

    dialog().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    await flushPromises()
    expect(shown).toBe(0)

    button('Previous cover').click()
    await flushPromises()
    expect(shown).toBe(2)
  })

  it('starts a new cover on its thumbnail, not on the last one the full size had loaded for', async () => {
    await render(0)
    large()!.dispatchEvent(new Event('load'))
    await flushPromises()

    button('Next cover').click()
    await flushPromises()

    expect(small().style.display).not.toBe('none')
    expect(large()!.style.display).toBe('none')
  })

  it('offers no stepping for a single cover', async () => {
    await render(0, [item('only')])

    expect([...dialog().querySelectorAll('button')].some((entry) => entry.getAttribute('aria-label') === 'Next cover')).toBe(false)
    expect(dialog().textContent).not.toContain('1 of 1')
  })
})
