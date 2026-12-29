import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent, h, useTemplateRef } from 'vue'

import { useSteadyList } from './useSteadyList'

const ROW = 40
const scrollTo = vi.fn<(options: ScrollToOptions) => void>()

/** jsdom has no layout: a box 100 high that scrolls, and rows of 40 in it. */
function mountList(rows: string[], scrolled: number) {
  const wrapper = mount(
    defineComponent({
      props: { rows: { type: Array<string>, required: true } },
      setup(props) {
        const list = useTemplateRef<HTMLElement>('list')
        useSteadyList(list)
        return () =>
          h('div', { style: 'overflow-y: auto' }, [
            h(
              'ul',
              { ref: 'list' },
              props.rows.map((row) => h('li', { key: row }, row)),
            ),
          ])
      },
    }),
    { attachTo: document.body, props: { rows } },
  )
  const scroller = wrapper.element as HTMLElement
  scroller.scrollTop = scrolled
  scroller.scrollTo = scrollTo as never
  return wrapper
}

describe('useSteadyList', () => {
  beforeEach(() => {
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const scroller = this.closest('div')!
      const top = this === scroller ? 0 : (this.tagName === 'LI' ? [...this.parentElement!.children].indexOf(this) * ROW : 0) - scroller.scrollTop
      return { top, bottom: top + ROW } as DOMRect
    })
  })
  afterEach(() => {
    vi.restoreAllMocks()
    scrollTo.mockReset()
    document.body.innerHTML = ''
  })

  it('keeps the row that is read where it is when others arrive above', async () => {
    const wrapper = mountList(['a', 'b', 'c', 'd'], 90)
    await wrapper.setProps({ rows: ['x', 'y', 'a', 'b', 'c', 'd'] })

    expect(scrollTo).toHaveBeenCalledWith({ top: 90 + 2 * ROW, behavior: 'instant' })
  })

  it('goes by the next row when the first one in view is gone', async () => {
    const wrapper = mountList(['a', 'b', 'c', 'd'], 90)
    await wrapper.setProps({ rows: ['x', 'y', 'z', 'a', 'b', 'd'] })

    expect(scrollTo).toHaveBeenCalledWith({ top: 90 + 2 * ROW, behavior: 'instant' })
  })

  it('leaves the start of the list alone, so that new rows are seen', async () => {
    const wrapper = mountList(['a', 'b', 'c'], 0)
    await wrapper.setProps({ rows: ['x', 'a', 'b', 'c'] })

    expect(scrollTo).not.toHaveBeenCalled()
  })
})
