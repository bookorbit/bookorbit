import { describe, expect, it } from 'vitest'
import { mount, RouterLinkStub } from '@vue/test-utils'
import type { TaxonomySummary } from '@bookorbit/types'
import BookCoverArtwork from '@/features/book/components/BookCoverArtwork.vue'
import TaxonomyIndexRow from './TaxonomyIndexRow.vue'

const item: TaxonomySummary = {
  id: 9,
  name: 'Fantasy',
  bookCount: 12,
  readCount: 3,
  readingCount: 0,
  libraryCount: 2,
  lastAddedAt: null,
  coverBookIds: [],
}

const to = { name: 'genre-detail', params: { id: 9 }, query: { libraryId: '2' } }

function mountRow(overrides: Partial<TaxonomySummary> = {}) {
  return mount(TaxonomyIndexRow, {
    props: { item: { ...item, ...overrides }, to },
    global: { stubs: { RouterLink: RouterLinkStub, BookCoverArtwork: true } },
  })
}

describe('TaxonomyIndexRow', () => {
  it('is a link to the given page, keeping the library filter', () => {
    const wrapper = mountRow()

    expect(wrapper.get('a').attributes('role')).toBe('row')
    expect(wrapper.findComponent(RouterLinkStub).props('to')).toEqual(to)
  })

  it('emits open on a plain click and leaves a Ctrl+click to the browser', async () => {
    const wrapper = mountRow()

    await wrapper.get('a').trigger('click', { ctrlKey: true })
    expect(wrapper.emitted('open')).toBeUndefined()

    await wrapper.get('a').trigger('click')
    expect(wrapper.emitted('open')).toEqual([[9]])
  })

  describe('cover urls', () => {
    function coverSrcs(wrapper: ReturnType<typeof mountRow>) {
      return wrapper.findAllComponents(BookCoverArtwork).map((cover) => cover.props('src'))
    }

    it('requests each cover by the version the server names, so a changed cover is a new url', () => {
      const wrapper = mountRow({ coverBookIds: [10, 11], coverVersionByBookId: { 10: 'ebook:v2:-', 11: 'ebook:v1:-' } })

      expect(coverSrcs(wrapper)).toEqual([
        `/api/v1/books/10/thumbnail?t=${encodeURIComponent('ebook:v2:-')}`,
        `/api/v1/books/11/thumbnail?t=${encodeURIComponent('ebook:v1:-')}`,
      ])
    })

    it('requests the bare path when the server names no versions', () => {
      const wrapper = mountRow({ coverBookIds: [10], coverVersionByBookId: undefined })

      expect(coverSrcs(wrapper)).toEqual(['/api/v1/books/10/thumbnail'])
    })

    it('draws one generated cover for a name whose books have none', () => {
      expect(coverSrcs(mountRow({ coverBookIds: [] }))).toEqual([null])
    })
  })
})
