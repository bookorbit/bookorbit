import { mount, RouterLinkStub } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import type { ReadingHistoryItem } from '@bookorbit/types'
import { i18n } from '@/i18n'
import HistoryReadPanel from '../components/HistoryReadPanel.vue'
import HistoryReadRow from '../components/HistoryReadRow.vue'

vi.mock('@/lib/api', () => ({ api: vi.fn<() => Promise<Response>>(async () => Response.json({ personalNote: null })) }))
vi.mock('@/features/auth/composables/useAuth', () => ({ useAuth: () => ({ user: ref({ id: 1, settings: {} }) }) }))

const issue: Partial<ReadingHistoryItem> = {
  title: 'amazing_stories_scan_04',
  authors: [],
  seriesName: 'Amazing Stories',
  seriesIndex: '4',
  issue: { date: '1928-07-01', precision: 'month', endDate: null, number: '4', numberEnd: null, volume: '3', label: null, special: false },
}

function textOf(component: typeof HistoryReadRow | typeof HistoryReadPanel, overrides: Partial<ReadingHistoryItem>) {
  const item: ReadingHistoryItem = {
    id: 5,
    bookId: 10,
    title: 'Ghost Story',
    authors: ['Peter Straub'],
    seriesName: 'Chowder Society',
    seriesIndex: '1',
    format: 'pdf',
    pageCount: null,
    coverVersion: null,
    startedOn: '2026-10-14',
    endedOn: '2026-10-19',
    outcome: 'completed',
    readNumber: 1,
    completedReads: 1,
    progressPercent: null,
    sessions: 1,
    seconds: 240,
    sources: ['web'],
    rating: null,
    highlightCount: 0,
    journalCount: 0,
    removedAt: null,
    ...overrides,
  }
  return mount(component as typeof HistoryReadRow, {
    props: { item, open: false, marks: undefined, ratingBusy: false },
    global: { stubs: { RouterLink: RouterLinkStub, HistoryCover: true, HistoryReadNotes: true } },
  }).text()
}

beforeEach(() => {
  i18n.global.locale.value = 'en'
})

describe('the line under a read', () => {
  it('names an issue of a magazine by its date, in the list and in the panel', () => {
    expect(textOf(HistoryReadRow, issue)).toContain('Amazing Stories · July 1928')
    expect(textOf(HistoryReadPanel, issue)).toContain('Amazing Stories · July 1928')
  })

  it('stays what it was for a book of a series', () => {
    expect(textOf(HistoryReadRow, {})).toContain('Peter Straub · Chowder Society #1')
    expect(textOf(HistoryReadPanel, {})).toContain('Peter Straub')
    expect(textOf(HistoryReadPanel, {})).not.toContain('Chowder Society')
  })
})
