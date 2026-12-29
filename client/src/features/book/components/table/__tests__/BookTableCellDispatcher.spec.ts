import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import type { BookCard } from '@bookorbit/types'
import type { CellType, ColumnId } from '@/features/book/composables/tableColumnSchema'
import BookTableCellDispatcher from '../BookTableCellDispatcher.vue'

function makeBook(overrides: Partial<BookCard> = {}): BookCard {
  return {
    id: 1,
    status: 'present',
    coverAspectRatio: '2/3',
    title: 'Book One',
    authors: ['Author A'],
    seriesName: null,
    seriesIndex: null,
    files: [],
    publishedDate: null,
    publishedYear: null,
    language: null,
    genres: [],
    tags: [],
    rating: null,
    readingProgress: null,
    readStatus: null,
    addedAt: '2026-01-01T00:00:00.000Z',
    updatedAt: null,
    coverVersion: 'legacy:2026-01-01T00:00:00.000Z',
    metadataScore: null,
    hasCover: false,
    hasMetadataLocks: false,
    lockedFields: [],
    subtitle: null,
    publisher: null,
    pageCount: null,
    isbn13: null,
    narrators: [],
    customMetadata: [],
    ...overrides,
  }
}

const baseProps = {
  book: makeBook(),
  colId: 'lockRow' as ColumnId,
  cellType: 'lockRow' as CellType,
  hasLockField: false,
  isLocked: false,
  isActive: false,
  isReadOnly: false,
  canEditMetadata: true,
  isFullyLocked: false,
  lockedFieldCount: 0,
  selectionMode: false,
  alwaysShowOpenLinkIcon: false,
  value: null,
}

const CoverCellStub = {
  name: 'BookTableCoverCell',
  props: ['isComic', 'isAudio'],
  template: '<div data-testid="cover-cell" :data-comic="isComic" />',
}

function mountDispatcher(overrides: Partial<typeof baseProps> = {}) {
  return mount(BookTableCellDispatcher, {
    props: { ...baseProps, ...overrides },
    global: {
      stubs: {
        Lock: { template: '<svg data-test="lock-icon" />' },
        LockOpen: { template: '<svg data-test="lock-open-icon" />' },
        BookTableCoverCell: CoverCellStub,
        Tooltip: { template: '<div><slot /></div>' },
        TooltipTrigger: { template: '<div><slot /></div>' },
        TooltipContent: { template: '<div data-testid="tooltip-content"><slot /></div>' },
      },
    },
  })
}

describe('BookTableCellDispatcher lock row', () => {
  it('renders unlocked state and emits lock-all', async () => {
    const wrapper = mountDispatcher({ isFullyLocked: false, lockedFieldCount: 0 })
    const button = wrapper.get('button')

    expect(button.attributes('aria-label')).toBe('Lock all fields')
    expect(button.classes()).toContain('text-muted-foreground')
    expect(wrapper.get('[data-testid="tooltip-content"]').text()).toBe('Lock all fields')

    await button.trigger('click')
    expect(wrapper.emitted('lockAll')).toBeTruthy()
    expect(wrapper.emitted('unlockAll')).toBeFalsy()
  })

  it('renders partial lock state in first column and emits lock-all', async () => {
    const wrapper = mountDispatcher({ isFullyLocked: false, lockedFieldCount: 2 })
    const button = wrapper.get('button')

    expect(button.attributes('aria-label')).toBe('Lock all fields')
    expect(button.classes()).toContain('text-amber-600/90')

    await button.trigger('click')
    expect(wrapper.emitted('lockAll')).toBeTruthy()
    expect(wrapper.emitted('unlockAll')).toBeFalsy()
  })

  it('disables the row lock toggle when the book sits in a library the user can only read', async () => {
    const wrapper = mountDispatcher({ isFullyLocked: false, lockedFieldCount: 2, canEditMetadata: false })
    const button = wrapper.get('button')

    expect(button.attributes('disabled')).toBeDefined()
    expect(button.classes()).toContain('text-amber-600/90')

    await button.trigger('click')
    expect(wrapper.emitted('lockAll')).toBeFalsy()
    expect(wrapper.emitted('unlockAll')).toBeFalsy()
  })

  it('passes the comic flag to the cover cell for comic primary files', () => {
    const book = makeBook({ files: [{ id: 1, format: 'cbz', role: 'primary', sizeBytes: null }] })
    const wrapper = mountDispatcher({ book, colId: 'cover' as const, cellType: 'cover' as const })

    expect(wrapper.find('[data-testid="cover-cell"]').attributes('data-comic')).toBe('true')
  })

  it.each(['epub', 'djvu'])('does not flag %s primary files as comics in the cover cell', (format) => {
    const book = makeBook({ files: [{ id: 1, format, role: 'primary', sizeBytes: null }] })
    const wrapper = mountDispatcher({ book, colId: 'cover' as const, cellType: 'cover' as const })

    expect(wrapper.find('[data-testid="cover-cell"]').attributes('data-comic')).toBe('false')
  })

  it('renders fully locked state and emits unlock-all', async () => {
    const wrapper = mountDispatcher({ isFullyLocked: true, lockedFieldCount: 12 })
    const button = wrapper.get('button')

    expect(button.attributes('aria-label')).toBe('Unlock all fields')
    expect(button.classes()).toContain('text-primary')
    expect(wrapper.get('[data-testid="tooltip-content"]').text()).toBe('Unlock all fields')

    await button.trigger('click')
    expect(wrapper.emitted('unlockAll')).toBeTruthy()
    expect(wrapper.emitted('lockAll')).toBeFalsy()
  })
})

describe('BookTableCellDispatcher published date of an issue', () => {
  const issue = {
    date: '1930-12-01',
    precision: 'month',
    endDate: null,
    number: '57',
    numberEnd: null,
    volume: null,
    label: null,
    special: false,
  } as const
  const published = { colId: 'publishedDate' as ColumnId, cellType: 'date' as CellType, value: '1930-12-01' as never }

  it('is as precise as the issue is dated', () => {
    expect(mountDispatcher({ ...published, book: makeBook({ issue }) }).text()).toBe('December 1930')
  })

  it('stays a day for books, and for other dates of an issue', () => {
    expect(mountDispatcher(published).text()).toBe('Dec 1, 1930')
    expect(mountDispatcher({ ...published, colId: 'addedAt' as ColumnId, book: makeBook({ issue }) }).text()).toBe('Dec 1, 1930')
  })

  it('falls back to the stored date when the issue has none', () => {
    const undated = { ...issue, date: null, precision: null }

    expect(mountDispatcher({ ...published, book: makeBook({ issue: undated }) }).text()).toBe('Dec 1, 1930')
  })
})
