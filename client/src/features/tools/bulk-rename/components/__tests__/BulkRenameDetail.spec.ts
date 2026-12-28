import { describe, expect, it } from 'vitest'
import { mount, RouterLinkStub } from '@vue/test-utils'
import type { BulkRenamePreviewItem } from '@bookorbit/types'

import BulkRenameDetail from '../BulkRenameDetail.vue'

function mountDetail(item: Partial<BulkRenamePreviewItem>) {
  return mount(BulkRenameDetail, {
    props: {
      item: { bookId: 2, title: 'Dune', currentPath: 'Incoming/scan.pdf', newPath: 'Dune/Dune.pdf', status: 'collision', ...item },
      kind: null,
      pattern: '{title}/{title}',
      siblings: [],
      index: 0,
      total: 1,
      selected: false,
      runnableCount: 0,
      fullCurrentPath: null,
      fullNewPath: null,
      showFullPaths: false,
    },
    global: { stubs: { RouterLink: RouterLinkStub } },
  })
}

describe('BulkRenameDetail', () => {
  it('says another copy uses the folder and links it', () => {
    const wrapper = mountDetail({ copyBookId: 1 })

    expect(wrapper.text()).toContain('Another copy of this book uses that folder.')
    expect(wrapper.text()).not.toContain('Another file already claims this destination.')
    const link = wrapper.findAllComponents(RouterLinkStub).find((entry) => entry.text() === 'Open the other book')
    expect(link?.props('to')).toEqual({ name: 'book-detail', params: { bookId: 1 } })
  })

  it('keeps the destination conflict message for any other conflict', () => {
    const wrapper = mountDetail({})

    expect(wrapper.text()).toContain('Another file already claims this destination.')
    expect(wrapper.text()).not.toContain('Another copy of this book uses that folder.')
  })
})
