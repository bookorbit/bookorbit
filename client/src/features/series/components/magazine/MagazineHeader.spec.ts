import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import type { BookIssue, SeriesDetail, SeriesIssue } from '@bookorbit/types'
import MagazineHeader from './MagazineHeader.vue'
import MagazineIssueTile from './MagazineIssueTile.vue'

const nothingKnown: BookIssue = {
  date: null,
  precision: null,
  endDate: null,
  number: null,
  numberEnd: null,
  volume: null,
  label: null,
  special: false,
}

const seriesIssue = (bookId: number, issue: Partial<BookIssue>) =>
  ({ bookId, title: `Issue ${bookId}`, issue: { ...nothingKnown, ...issue }, status: 'unread', progress: null }) as unknown as SeriesIssue

function tiles(info: Partial<SeriesDetail>) {
  const wrapper = mount(MagazineHeader, {
    props: {
      info: { id: 1, name: 'Weird Tales', kind: 'periodical', ...info } as SeriesDetail,
      newestBooks: [],
      issueCount: 3,
      readCount: 0,
      undatedCount: 0,
      canEdit: true,
      openingEditor: false,
    },
    global: { stubs: { SeriesCoverFan: true, MagazineIssueTile: true } },
  })
  return wrapper.findAllComponents(MagazineIssueTile).map((tile) => tile.props('issue').bookId)
}

describe('MagazineHeader', () => {
  it.each([
    ['a date', { date: '1923-03-01', precision: 'month' as const }],
    ['a number', { number: '57' }],
  ])('names the newest issue by %s', (_case, issue) => {
    expect(tiles({ latestIssue: seriesIssue(7, issue) })).toEqual([7])
  })

  it('calls no issue the newest when they have neither, but still shows the one being read', () => {
    expect(tiles({ latestIssue: seriesIssue(7, {}), readingIssue: seriesIssue(8, {}) })).toEqual([8])
  })
})
