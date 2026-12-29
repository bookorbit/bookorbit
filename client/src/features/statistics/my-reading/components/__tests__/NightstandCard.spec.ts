import { mount, RouterLinkStub } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import type { NightstandBook, NightstandResponse } from '@bookorbit/types'
import { i18n } from '@/i18n'
import NightstandCard from '../NightstandCard.vue'

const answer = vi.hoisted(() => ({ books: [] as unknown[] }))

vi.mock('../../composables/useMyReadingQuery', () => ({
  useMyReadingQuery: () => ({
    data: ref({ total: answer.books.length, books: answer.books } as NightstandResponse),
    loading: ref(false),
    error: ref(false),
  }),
}))

function book(overrides: Partial<NightstandBook>): NightstandBook {
  return {
    bookId: 1,
    title: 'scan_0043',
    authors: [],
    hasCover: false,
    coverVersion: null,
    percentage: 40,
    lastReadAt: '2026-01-01T00:00:00.000Z',
    medium: 'reading',
    timeLeftSeconds: null,
    stalled: false,
    ...overrides,
  }
}

function rowText(overrides: Partial<NightstandBook>): string {
  answer.books = [book(overrides)]
  return mount(NightstandCard, { global: { stubs: { RouterLink: RouterLinkStub, StatisticsCover: true } } })
    .get('li')
    .text()
}

beforeEach(() => {
  i18n.global.locale.value = 'en'
})

describe('NightstandCard', () => {
  it('says which issue of its magazine a book without authors is', () => {
    const issue = {
      date: '1928-07-01',
      precision: 'month',
      endDate: null,
      number: '4',
      numberEnd: null,
      volume: null,
      label: null,
      special: false,
    } as const

    const text = rowText({ seriesName: 'Amazing Stories', issue })

    expect(text).toContain('Amazing Stories · July 1928')
    expect(text).not.toContain('Unknown author')
  })

  it('keeps the authors of any other book, and says when there are none', () => {
    expect(rowText({ authors: ['Frank Herbert'] })).toContain('Frank Herbert')
    expect(rowText({})).toContain('Unknown author')
  })
})
