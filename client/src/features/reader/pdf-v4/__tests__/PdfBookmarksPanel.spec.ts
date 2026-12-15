import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import PdfBookmarksPanel from '../components/PdfBookmarksPanel.vue'
import type { PdfPageBookmark } from '../composables/usePdfBookmarks'

function makeBookmark(id: number, pageIndex: number, overrides: Partial<PdfPageBookmark> = {}): PdfPageBookmark {
  return {
    id,
    bookId: 7,
    bookFileId: 42,
    pageIndex,
    title: `Page ${pageIndex + 1}`,
    note: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

function mountPanel(props: Partial<InstanceType<typeof PdfBookmarksPanel>['$props']> = {}) {
  return mount(PdfBookmarksPanel, { props: { bookmarks: [], visiblePages: [], ...props } })
}

describe('PdfBookmarksPanel', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it('shows each bookmark with its title, note and page', () => {
    const wrapper = mountPanel({
      bookmarks: [makeBookmark(1, 3, { title: 'Proof of the lemma', note: 'Check the second case' }), makeBookmark(2, 11)],
    })

    const rows = wrapper.findAll('li')
    expect(rows).toHaveLength(2)
    expect(rows[0]!.text()).toContain('Proof of the lemma')
    expect(rows[0]!.text()).toContain('Check the second case')
    expect(rows[0]!.text()).toContain('Page 4')
    expect(rows[1]!.text()).toContain('Page 12')
  })

  it('names a bookmark saved without a title', () => {
    const wrapper = mountPanel({ bookmarks: [makeBookmark(1, 0, { title: '' })] })

    expect(wrapper.get('li').text()).toContain('Bookmark')
  })

  it('says so when there are no bookmarks and offers no search', () => {
    const wrapper = mountPanel()

    expect(wrapper.text()).toContain('No bookmarks yet')
    expect(wrapper.find('input[type="search"]').exists()).toBe(false)
  })

  it('shows a loading state instead of the empty state while the bookmarks load', () => {
    const wrapper = mountPanel({ loading: true })

    expect(wrapper.get('[role="status"]').text()).toContain('Loading PDF bookmarks')
    expect(wrapper.text()).not.toContain('No bookmarks yet')
  })

  it('shows an accessible retry state instead of an empty list after a failed load', async () => {
    const wrapper = mountPanel({ loadError: true })

    expect(wrapper.get('[role="alert"]').text()).toContain('Could not load bookmarks for this PDF.')
    expect(wrapper.text()).not.toContain('No bookmarks yet')

    await wrapper.get('[role="alert"] button').trigger('click')
    expect(wrapper.emitted('retry')).toHaveLength(1)
  })

  it('marks the bookmarks on the pages on screen as the current ones', () => {
    const wrapper = mountPanel({ bookmarks: [makeBookmark(1, 3), makeBookmark(2, 4), makeBookmark(3, 9)], visiblePages: [4, 5] })

    const current = wrapper.findAll('li').map((row) => row.find('button').attributes('aria-current'))
    expect(current).toEqual([undefined, 'location', undefined])
    expect(wrapper.findAll('li')[1]!.classes()).toContain('bg-primary/10')
    expect(wrapper.findAll('li')[0]!.classes()).not.toContain('bg-primary/10')
  })

  it('scrolls the current bookmark into view', async () => {
    const scrollIntoView = vi.fn<() => void>()
    Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: scrollIntoView })

    const wrapper = mountPanel({ bookmarks: [makeBookmark(1, 3), makeBookmark(2, 40)], visiblePages: [40] })
    await wrapper.vm.$nextTick()
    await wrapper.vm.$nextTick()

    expect(scrollIntoView).toHaveBeenCalledOnce()
    expect(wrapper.get('[data-pdf-active-page-bookmark]').text()).toContain('Page 41')
  })

  it('asks the reader to go to a bookmarked page', async () => {
    const bookmark = makeBookmark(1, 6)
    const wrapper = mountPanel({ bookmarks: [bookmark] })

    await wrapper.get('li > button').trigger('click')

    expect(wrapper.emitted('navigate')).toEqual([[bookmark]])
  })

  it('offers edit and delete on every row, available without hover on touch screens', async () => {
    const first = makeBookmark(1, 0)
    const second = makeBookmark(2, 1)
    const wrapper = mountPanel({ bookmarks: [first, second] })

    const edit = wrapper.findAll('button[aria-label="Edit bookmark"]')
    const remove = wrapper.findAll('button[aria-label="Delete bookmark"]')
    expect(edit).toHaveLength(2)
    expect(remove).toHaveLength(2)
    expect(edit[0]!.classes()).toContain('opacity-100')
    expect(remove[0]!.classes()).toContain('opacity-100')

    await edit[1]!.trigger('click')
    await remove[0]!.trigger('click')

    expect(wrapper.emitted('edit')).toEqual([[second]])
    expect(wrapper.emitted('delete')).toEqual([[1]])
    expect(wrapper.emitted('navigate')).toBeUndefined()
  })

  it('filters by title, note or page number', async () => {
    const wrapper = mountPanel({
      bookmarks: [
        makeBookmark(1, 0, { title: 'Introduction' }),
        makeBookmark(2, 11, { title: 'Exercises', note: 'Revisit the proof' }),
        makeBookmark(3, 29),
      ],
    })
    const search = wrapper.get('input[type="search"]')

    await search.setValue('intro')
    expect(wrapper.findAll('li')).toHaveLength(1)

    await search.setValue('PROOF')
    expect(wrapper.get('li').text()).toContain('Exercises')

    await search.setValue('30')
    expect(wrapper.get('li').text()).toContain('Page 30')
  })

  it('says nothing matches instead of showing the empty state when the filter finds nothing', async () => {
    const wrapper = mountPanel({ bookmarks: [makeBookmark(1, 0)] })

    await wrapper.get('input[type="search"]').setValue('zzz')

    expect(wrapper.find('li').exists()).toBe(false)
    expect(wrapper.text()).toContain('No bookmarks match your filters')
    expect(wrapper.text()).not.toContain('No bookmarks yet')
  })
})
