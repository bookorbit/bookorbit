import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import type { SeriesKind } from '@bookorbit/types'
import SeriesStatusTabs from './SeriesStatusTabs.vue'

const facets = { all: 12, notStarted: 2, inProgress: 8, complete: 2, hasGaps: 0 }

function tabs(kind?: SeriesKind) {
  const wrapper = mount(SeriesStatusTabs, { props: { status: null, facets, kind } })
  return { wrapper, labels: wrapper.findAll('[role="tab"]').map((tab) => tab.text().replace(/\s+/g, ' ')) }
}

describe('SeriesStatusTabs', () => {
  it('keeps its five tabs for book series', () => {
    expect(tabs().labels).toEqual(['All 12', 'Reading 8', 'Unread 2', 'Complete 2', 'Gaps 0'])
    expect(tabs('books').labels).toHaveLength(5)
  })

  it('calls a magazine read rather than complete, and offers no gaps', () => {
    const { wrapper, labels } = tabs('periodical')

    expect(labels).toEqual(['All 12', 'Reading 8', 'Unread 2', 'Read 2'])
    expect(wrapper.get('[role="tablist"]').attributes('aria-label')).toMatch(/magazine/i)
  })

  it('still filters by the same status', async () => {
    const { wrapper } = tabs('periodical')

    await wrapper.findAll('[role="tab"]')[3]!.trigger('click')

    expect(wrapper.emitted('select')).toEqual([['complete']])
  })
})
