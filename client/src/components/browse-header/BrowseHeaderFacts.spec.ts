import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { Tablet } from '@lucide/vue'
import BrowseHeaderFacts from './BrowseHeaderFacts.vue'

describe('BrowseHeaderFacts', () => {
  it('separates the facts with dots and draws an icon only where a fact has one', () => {
    const wrapper = mount(BrowseHeaderFacts, {
      props: {
        facts: [
          { key: 'count', text: '473 books' },
          { key: 'kobo', text: 'Syncs to Kobo', icon: Tablet },
        ],
      },
    })

    expect(wrapper.findAll('.truncate').map((fact) => fact.text())).toEqual(['473 books', 'Syncs to Kobo'])
    expect(wrapper.findAll('.rounded-full')).toHaveLength(1)
    expect(wrapper.findAll('svg')).toHaveLength(1)
  })

  it('takes the dot away with a fact the phone header leaves out', () => {
    const wrapper = mount(BrowseHeaderFacts, {
      props: {
        facts: [
          { key: 'count', text: '473 books' },
          { key: 'editions', text: '655 editions', hideOnPhone: true },
          { key: 'size', text: '3 GB' },
        ],
      },
    })

    expect(wrapper.findAll('.rounded-full').map((dot) => dot.classes('hidden'))).toEqual([true, false])
    expect(wrapper.findAll('.truncate').map((fact) => fact.classes('hidden'))).toEqual([false, true, false])
  })
})
