import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import type { ReleaseHighlight } from '@bookorbit/types'

import HighlightItem from '../HighlightItem.vue'

function highlight(overrides: Partial<ReleaseHighlight> = {}): ReleaseHighlight {
  return { icon: null, title: 'Android app', body: 'Get it on Google Play today.', media: [], ...overrides }
}

describe('HighlightItem', () => {
  it('links the parts that carry an address and keeps the rest as text', () => {
    const wrapper = mount(HighlightItem, {
      props: {
        highlight: highlight({
          bodyParts: [{ text: 'Get it on ' }, { text: 'Google Play', url: 'https://play.google.com/store' }, { text: ' today.' }],
        }),
      },
    })

    const link = wrapper.get('a')
    expect(link.text()).toBe('Google Play')
    expect(link.attributes()).toMatchObject({ href: 'https://play.google.com/store', target: '_blank', rel: 'noopener noreferrer' })
    expect(wrapper.get('p.text-muted-foreground').text()).toBe('Get it on Google Play today.')
  })

  it('shows the plain body from a server that sends no parts', () => {
    const wrapper = mount(HighlightItem, { props: { highlight: highlight() } })

    expect(wrapper.find('a').exists()).toBe(false)
    expect(wrapper.get('p.text-muted-foreground').text()).toBe('Get it on Google Play today.')
  })

  it('never links an address that is not http or https', () => {
    const wrapper = mount(HighlightItem, {
      props: { highlight: highlight({ body: 'Click', bodyParts: [{ text: 'Click', url: 'javascript:alert(1)' }] }) },
    })

    expect(wrapper.find('a').exists()).toBe(false)
    expect(wrapper.get('p.text-muted-foreground').text()).toBe('Click')
  })
})
