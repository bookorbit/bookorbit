import { mount, RouterLinkStub } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import type { CawpileRating, ReadingHistoryItem } from '@bookorbit/types'
import { i18n } from '@/i18n'
import CawpileRatingControl from '@/features/book/components/cawpile/CawpileRatingControl.vue'
import HistoryReadRow from '../components/HistoryReadRow.vue'

vi.mock('@/lib/api', () => ({ api: vi.fn<() => Promise<Response>>(async () => Response.json({ personalNote: null })) }))

const auth = vi.hoisted(() => ({ settings: {} as { cawpileRatings?: boolean } }))

vi.mock('@/features/auth/composables/useAuth', () => ({ useAuth: () => ({ user: ref({ id: 1, settings: auth.settings }) }) }))

const scored: CawpileRating = { variant: 'fiction', scores: { c: 9, a: 8, w: 9, p: 7, i: 8, l: 8, e: 10 }, score: 8.4 }

function item(overrides: Partial<ReadingHistoryItem> = {}): ReadingHistoryItem {
  return {
    id: 5,
    bookId: 10,
    title: 'Ghost Story',
    authors: ['Peter Straub'],
    seriesName: null,
    seriesIndex: null,
    format: 'epub',
    pageCount: 567,
    coverVersion: null,
    startedOn: '2026-10-14',
    endedOn: '2026-10-19',
    outcome: 'completed',
    readNumber: 1,
    completedReads: 1,
    progressPercent: null,
    sessions: 4,
    seconds: 240,
    sources: ['web'],
    rating: 4,
    highlightCount: 0,
    journalCount: 0,
    removedAt: null,
    ...overrides,
  } as ReadingHistoryItem
}

function mountRow(read: ReadingHistoryItem, open = false) {
  const persistCawpile = vi.fn<(attemptId: number, request: unknown) => Promise<boolean>>().mockResolvedValue(true)
  const wrapper = mount(HistoryReadRow, {
    props: { item: read, open, marks: undefined, ratingBusy: false, persistCawpile },
    global: { stubs: { RouterLink: RouterLinkStub, HistoryCover: true } },
  })
  return { wrapper, persistCawpile }
}

function setCawpile(on: boolean) {
  auth.settings = on ? { cawpileRatings: true } : {}
}

beforeEach(() => {
  i18n.global.locale.value = 'en'
})

describe('HistoryReadRow CAWPILE', () => {
  it('leaves a scored row as it was while the setting is off', () => {
    setCawpile(false)
    const { wrapper } = mountRow(item({ cawpile: scored }))

    expect(wrapper.findAllComponents(CawpileRatingControl)).toHaveLength(0)
    expect(wrapper.find('[data-test="read-rating-line"]').exists()).toBe(false)
  })

  it('shows a chip on a collapsed row only when the read is scored', () => {
    setCawpile(true)

    expect(
      mountRow(item({ cawpile: scored }))
        .wrapper.get('[data-cawpile-chip]')
        .attributes('aria-label'),
    ).toBe('CAWPILE score 8.4 out of 10')
    expect(
      mountRow(item({ cawpile: null }))
        .wrapper.find('[data-cawpile-chip]')
        .exists(),
    ).toBe(false)
  })

  it('offers the empty chip once the row is open, and saves for this read', async () => {
    setCawpile(true)
    const { wrapper, persistCawpile } = mountRow(item({ cawpile: null }), true)

    const control = wrapper.getComponent(CawpileRatingControl)
    expect(wrapper.get('[data-cawpile-chip]').attributes('aria-label')).toBe('Rate with CAWPILE')
    await control.props('persist')(null)
    expect(persistCawpile).toHaveBeenCalledWith(5, null)
  })

  it('widens the meta column a rem from 60rem only while the setting is on, so the stars and the chip share one line', () => {
    setCawpile(false)
    const off = mountRow(item({ cawpile: scored })).wrapper
    expect(off.get('article').attributes('class')).toBe(
      'group relative grid grid-cols-[40px_minmax(0,1fr)] gap-x-3 rounded-lg px-1.5 py-3 transition-colors hover:bg-muted/45 md:grid-cols-[3.75rem_44px_minmax(0,1fr)_13rem] md:gap-x-3.5 md:px-2 2xl:grid-cols-[3.75rem_44px_minmax(0,1fr)_17rem_5.5rem]',
    )

    setCawpile(true)
    const on = mountRow(item({ cawpile: scored })).wrapper
    const classes = on.get('article').classes()
    expect(classes).toContain('md:grid-cols-[3.75rem_44px_minmax(0,1fr)_13rem]')
    expect(classes).toContain('min-[60rem]:grid-cols-[3.75rem_44px_minmax(0,1fr)_14rem]')
    expect(classes).toContain('2xl:grid-cols-[3.75rem_44px_minmax(0,1fr)_14rem_13rem]')
  })

  it('gives a rated read the same rating line whether or not it is scored, so the rows match in height', () => {
    setCawpile(true)

    const plain = mountRow(item({ rating: 4, cawpile: null })).wrapper.get('[data-test="read-rating-line"]')
    const scoredLine = mountRow(item({ rating: 4, cawpile: scored })).wrapper.get('[data-test="read-rating-line"]')
    expect(plain.classes()).toEqual(scoredLine.classes())
    expect(plain.find('[role="img"]').exists()).toBe(true)
    expect(plain.find('[data-cawpile-chip]').exists()).toBe(false)
    const unrated = mountRow(item({ rating: null, cawpile: null })).wrapper
    expect(unrated.find('[data-test="read-rating-line"]').exists()).toBe(false)
  })

  it('puts the chip beside the stars in the stars column of the widest layout too', () => {
    setCawpile(true)
    const { wrapper } = mountRow(item({ rating: 4, cawpile: scored }))

    const columns = wrapper.findAll('article > div')
    const starsColumn = columns[columns.length - 1]!
    expect(starsColumn.find('[role="img"]').exists()).toBe(true)
    expect(starsColumn.get('[data-cawpile-chip]').attributes('aria-label')).toBe('CAWPILE score 8.4 out of 10')
  })
})
