import { describe, expect, it } from 'vitest'
import { mount, RouterLinkStub } from '@vue/test-utils'
import type { BookIssue, SeriesIssue, SeriesSummary } from '@bookorbit/types'
import BookCoverArtwork from '@/features/book/components/BookCoverArtwork.vue'
import SeriesIndexRow from './SeriesIndexRow.vue'

const base: SeriesSummary = {
  id: 9,
  name: 'Harbor of Lanterns',
  bookCount: 30,
  readCount: 22,
  readingCount: 1,
  authors: ['Mio Tanabe'],
  coverBookIds: [1],
  lastAddedAt: null,
  libraryNames: ['Manga'],
  expectedBookCount: null,
  ownedVolumeCount: 10,
  readVolumeCount: 10,
  readingVolumeCount: 0,
  volumes: Array.from({ length: 10 }, (_, i) => ({ index: i + 1, bookId: i + 1, title: `Vol. ${i + 1}`, status: 'read' as const })),
  volumesTruncated: false,
  gaps: [],
  gapCount: 0,
  nextBookId: 23,
  nextIndex: '93',
  nextTitle: 'Embers',
  nextUnit: 'chapter',
  unitCounts: { volume: 10, chapter: 20, issue: 0 },
  chapterReadCount: 12,
  chapterGaps: [],
  chapterGapCount: 0,
}

function mountRow(overrides: Partial<SeriesSummary> = {}) {
  return mount(SeriesIndexRow, {
    props: { series: { ...base, ...overrides } },
    global: { stubs: { RouterLink: RouterLinkStub, BookCoverArtwork: true } },
  })
}

function caption(wrapper: ReturnType<typeof mountRow>) {
  return wrapper.get('[data-testid="series-row-caption"]')
}

describe('SeriesIndexRow', () => {
  it('keeps the caption and Up Next of a series without units', () => {
    const wrapper = mountRow({
      unitCounts: undefined,
      chapterReadCount: undefined,
      chapterGaps: undefined,
      chapterGapCount: undefined,
      nextUnit: undefined,
      gaps: [11, 12],
      gapCount: 2,
      readVolumeCount: 4,
    })

    expect(caption(wrapper).text()).toBe('Missing #11, #12')
    expect(caption(wrapper).classes()).toContain('text-destructive')
    expect(wrapper.text()).toContain('#93 · Embers')
    expect(wrapper.text()).toContain('4/10')
  })

  it('counts chapters under the ladder and in the progress', () => {
    const wrapper = mountRow()

    expect(caption(wrapper).text()).toBe('20 chapters · 12 read')
    expect(caption(wrapper).find('.text-destructive').exists()).toBe(false)
    expect(wrapper.text()).toContain('22/30')
    expect(wrapper.text()).toContain('73%')
  })

  it('names missing volumes and chapters by kind', () => {
    const wrapper = mountRow({ gaps: [11], gapCount: 1, chapterGaps: [93, 95], chapterGapCount: 4 })

    expect(caption(wrapper).text()).toBe('Missing Vol. 11 · 20 chapters · 12 read · missing Ch. 93, Ch. 95 +2')
    expect(
      caption(wrapper)
        .findAll('.text-destructive')
        .map((part) => part.text()),
    ).toEqual(['Missing Vol. 11', 'missing Ch. 93, Ch. 95 +2'])
  })

  it('calls them issues when the series holds more issues', () => {
    const wrapper = mountRow({ unitCounts: { volume: 2, chapter: 0, issue: 16 }, chapterGaps: [13, 14], chapterGapCount: 2 })

    expect(caption(wrapper).text()).toBe('16 issues · 12 read · missing #13, #14')
  })

  it('leads Up Next with the unit token', () => {
    expect(mountRow().text()).toContain('Ch. 93 · Embers')
    expect(mountRow({ nextUnit: 'volume', nextIndex: '4', nextTitle: 'Low Water' }).text()).toContain('Vol. 4 · Low Water')
    expect(mountRow({ nextUnit: 'issue', nextIndex: '12', nextTitle: 'The Long Night' }).text()).toContain('#12 · The Long Night')
  })

  it('drops the token when the next title already carries it', () => {
    const wrapper = mountRow({ nextUnit: 'issue', nextIndex: '12', nextTitle: 'Night Warden #12' })

    expect(wrapper.text()).toContain('Night Warden #12')
    expect(wrapper.text()).not.toContain('#12 · Night Warden #12')
  })

  it('says how much of the series is read in its accessible name', () => {
    expect(mountRow().get('a').attributes('aria-label')).toBe('Harbor of Lanterns, 22 of 30 read')
  })

  describe('cover urls', () => {
    function coverSrcs(wrapper: ReturnType<typeof mountRow>) {
      return wrapper.findAllComponents(BookCoverArtwork).map((cover) => cover.props('src'))
    }

    it('requests each cover by the version the server names, so a changed cover is a new url', () => {
      const wrapper = mountRow({ coverVersionByBookId: { 1: 'ebook:v2:-', 2: 'ebook:v1:-', 3: 'ebook:v1:-' } })

      expect(coverSrcs(wrapper)).toEqual([
        `/api/v1/books/1/thumbnail?t=${encodeURIComponent('ebook:v2:-')}`,
        `/api/v1/books/2/thumbnail?t=${encodeURIComponent('ebook:v1:-')}`,
        `/api/v1/books/3/thumbnail?t=${encodeURIComponent('ebook:v1:-')}`,
      ])
    })

    it('still draws the covers when the server names no versions at all', () => {
      expect(coverSrcs(mountRow({ coverVersionByBookId: undefined }))).toEqual([
        '/api/v1/books/1/thumbnail',
        '/api/v1/books/2/thumbnail',
        '/api/v1/books/3/thumbnail',
      ])
    })
  })
})

const december: BookIssue = {
  date: '1930-12-01',
  precision: 'month',
  endDate: null,
  number: '57',
  numberEnd: null,
  volume: null,
  label: null,
  special: false,
}

function latest(overrides: Partial<SeriesIssue> = {}): SeriesIssue {
  return {
    bookId: 152,
    title: null,
    hasCover: true,
    coverVersion: null,
    issue: december,
    status: 'unread',
    progress: null,
    ...overrides,
  }
}

const magazine: Partial<SeriesSummary> = {
  kind: 'periodical',
  name: 'Amazing Stories',
  authors: [],
  bookCount: 61,
  readCount: 37,
  readingCount: 1,
  ownedVolumeCount: 61,
  readVolumeCount: 37,
  readingVolumeCount: 1,
  volumes: [],
  nextBookId: null,
  nextIndex: null,
  nextTitle: null,
  unitCounts: { volume: 0, chapter: 0, issue: 61 },
  chapterReadCount: 37,
  latestIssue: latest(),
  firstYear: 1926,
  lastYear: 1930,
}

describe('SeriesIndexRow for a magazine', () => {
  it('counts issues and years, and names the newest issue', () => {
    const wrapper = mountRow(magazine)

    expect(caption(wrapper).get('.caption-years').text()).toBe('61 issues · 1926-1930')
    expect(caption(wrapper).get('.caption-latest').text()).toBe('61 issues · latest Dec 1930')
    expect(wrapper.text()).toContain('37/61')
    expect(wrapper.text()).toContain('61%')
    expect(wrapper.text()).toContain('December 1930')
    expect(wrapper.text()).not.toMatch(/volume|chapter|missing|#57/i)
  })

  it('opens the magazine page', () => {
    const wrapper = mountRow(magazine)

    expect(wrapper.findComponent(RouterLinkStub).props('to')).toEqual({ name: 'magazine-detail', params: { seriesId: 9 } })
    expect(wrapper.get('a').attributes('aria-label')).toContain('December 1930')
  })

  it.each([
    ['unread', null, 'Unread'],
    ['read', null, 'Read'],
    ['reading', 46, '46% read'],
    ['reading', null, 'Reading'],
  ] as const)('heads the newest issue with its status: %s at %s', (status, progress, kicker) => {
    const wrapper = mountRow({ ...magazine, latestIssue: latest({ status, progress }) })

    expect(wrapper.get('.cell-next').text()).toBe(`${kicker}December 1930`)
  })

  it('says there is no date rather than leaving the column empty', () => {
    const undated = { ...december, date: null, precision: null, number: null }

    expect(
      mountRow({ ...magazine, latestIssue: null })
        .get('.cell-next')
        .text(),
    ).toBe('No date')
    expect(
      mountRow({ ...magazine, latestIssue: latest({ issue: undated }) })
        .get('.cell-next')
        .text(),
    ).toBe('UnreadNo date')
  })

  it('leaves the total to the caption once both numbers have four digits', () => {
    const total = (count: number) =>
      mountRow({ ...magazine, ownedVolumeCount: count, unitCounts: { volume: 0, chapter: 0, issue: count } }).find('.progress-total--in-caption')

    expect(total(999).exists()).toBe(false)
    expect(total(5000).exists()).toBe(true)
  })

  it('keeps one placeholder cover for a magazine without any', () => {
    const wrapper = mountRow({ ...magazine, coverBookIds: [] })

    expect(wrapper.findAllComponents(BookCoverArtwork)).toHaveLength(1)
    expect(wrapper.findComponent(BookCoverArtwork).props('hasCover')).toBe(false)
  })
})
