import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { BookCard, BookMetadataLockField } from '@bookorbit/types'

vi.mock('../useTableLocks', () => ({
  useTableLocks: vi.fn<() => ReturnType<typeof import('../useTableLocks').useTableLocks>>(),
}))

vi.mock('@bookorbit/types', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@bookorbit/types')>()
  return {
    ...actual,
    isAudioFormat: vi.fn<(fmt: string) => boolean>((fmt) => ['m4b', 'mp3', 'aac', 'm4a'].includes(fmt.toLowerCase())),
  }
})

import { useTableCellHelpers } from '../useTableCellHelpers'
import type { useTableLocks } from '../useTableLocks'

function makeBook(overrides: Partial<BookCard> = {}): BookCard {
  return {
    id: 1,
    status: 'present',
    coverAspectRatio: '2/3',
    title: 'Test Book',
    authors: ['Author One'],
    seriesName: null,
    seriesIndex: null,
    files: [],
    publishedDate: null,
    publishedYear: null,
    language: null,
    genres: [],
    rating: null,
    readingProgress: null,
    readStatus: null,
    addedAt: '2025-01-01T00:00:00.000Z',
    updatedAt: null,
    coverVersion: 'legacy:2025-01-01T00:00:00.000Z',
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
    tags: [],
    ...overrides,
  }
}

function makeMockLocks(overrides: Partial<ReturnType<typeof useTableLocks>> = {}): ReturnType<typeof useTableLocks> {
  return {
    locksByBookId: { value: new Map() } as never,
    initBook: vi.fn<(bookId: number, fields: BookMetadataLockField[]) => void>(),
    getFields: vi.fn<(bookId: number) => BookMetadataLockField[]>(() => []),
    isLocked: vi.fn<(bookId: number, field: BookMetadataLockField) => boolean>(() => false),
    isPending: vi.fn<(bookId: number) => boolean>(() => false),
    toggleField: vi.fn<(bookId: number, field: BookMetadataLockField) => Promise<void>>(),
    lockAll: vi.fn<(bookId: number) => Promise<void>>(),
    unlockAll: vi.fn<(bookId: number) => Promise<void>>(),
    resetBook: vi.fn<(bookId: number) => void>(),
    pruneStaleEntries: vi.fn<(activeBookIds: Set<number>) => void>(),
    ...overrides,
  }
}

describe('useTableCellHelpers', () => {
  let locks: ReturnType<typeof useTableLocks>
  let isReadOnly: boolean
  let helpers: ReturnType<typeof useTableCellHelpers>

  beforeEach(() => {
    isReadOnly = false
    locks = makeMockLocks()
    helpers = useTableCellHelpers(locks, () => isReadOnly)
  })

  describe('getCellValue', () => {
    it('returns accessor result for a column with an accessor', () => {
      const book = makeBook({ title: 'Dune' })
      expect(helpers.getCellValue(book, 'title')).toBe('Dune')
    })

    it('returns null for a column without an accessor', () => {
      const book = makeBook()
      expect(helpers.getCellValue(book, 'format')).toBeNull()
    })
  })

  describe('isCellLocked', () => {
    it('returns false for a column without a lockField', () => {
      const book = makeBook()
      expect(helpers.isCellLocked(book, 'format')).toBe(false)
    })

    it('delegates to locks.isLocked for a lockable column', () => {
      const book = makeBook({ id: 42 })
      helpers.isCellLocked(book, 'title')
      expect(locks.isLocked).toHaveBeenCalledWith(42, 'title')
    })

    it('returns true when locks.isLocked returns true', () => {
      locks = makeMockLocks({ isLocked: vi.fn<(bookId: number, field: BookMetadataLockField) => boolean>(() => true) })
      helpers = useTableCellHelpers(locks, () => false)
      expect(helpers.isCellLocked(makeBook(), 'title')).toBe(true)
    })
  })

  describe('isCellReadOnly', () => {
    it('returns true for a non-editable column', () => {
      const book = makeBook()
      expect(helpers.isCellReadOnly(book, { id: 'format', isEditable: false })).toBe(true)
    })

    it('returns true for narrators on a non-audio book', () => {
      const book = makeBook({ files: [{ id: 1, format: 'epub', role: 'primary', sizeBytes: 0 }] })
      expect(helpers.isCellReadOnly(book, { id: 'narrators', isEditable: true })).toBe(true)
    })

    it('returns false for narrators on an audio book when unlocked', () => {
      const book = makeBook({ files: [{ id: 1, format: 'm4b', role: 'primary', sizeBytes: 0 }] })
      locks = makeMockLocks({ isLocked: vi.fn<(bookId: number, field: BookMetadataLockField) => boolean>(() => false) })
      helpers = useTableCellHelpers(locks, () => false)
      expect(helpers.isCellReadOnly(book, { id: 'narrators', isEditable: true })).toBe(false)
    })

    it('returns true when the cell is locked', () => {
      locks = makeMockLocks({ isLocked: vi.fn<(bookId: number, field: BookMetadataLockField) => boolean>(() => true) })
      helpers = useTableCellHelpers(locks, () => false)
      const book = makeBook()
      expect(helpers.isCellReadOnly(book, { id: 'title', isEditable: true })).toBe(true)
    })

    it('locks metadata columns on rows whose library the user can only read, but keeps personal reading state editable', () => {
      const canEdit = vi.fn<(book: BookCard) => boolean>((book) => book.libraryId === 1)
      helpers = useTableCellHelpers(locks, () => false, undefined, canEdit)

      expect(helpers.isCellReadOnly(makeBook({ libraryId: 2 }), { id: 'title', isEditable: true })).toBe(true)
      expect(helpers.isCellReadOnly(makeBook({ libraryId: 2 }), { id: 'readStatus', isEditable: true })).toBe(false)
      expect(helpers.isCellReadOnly(makeBook({ libraryId: 2 }), { id: 'rating', isEditable: true })).toBe(false)
      expect(helpers.isCellReadOnly(makeBook({ libraryId: 1 }), { id: 'title', isEditable: true })).toBe(false)
    })

    it('returns true when isReadOnly global flag is set', () => {
      isReadOnly = true
      const book = makeBook()
      expect(helpers.isCellReadOnly(book, { id: 'title', isEditable: true })).toBe(true)
    })

    it('returns false for editable, unlocked, non-readonly cell', () => {
      const book = makeBook({ files: [] })
      expect(helpers.isCellReadOnly(book, { id: 'title', isEditable: true })).toBe(false)
    })

    it('returns true for a custom column when book has no customMetadata entry (field not enabled)', () => {
      const book = makeBook({ customMetadata: [] })
      expect(helpers.isCellReadOnly(book, { id: 'custom:42', isEditable: true })).toBe(true)
    })

    it('returns false for a custom column when book has a matching entry (field is enabled)', () => {
      const book = makeBook({
        customMetadata: [{ fieldId: 42, key: 'award', label: 'Award', type: 'text', displayOrder: 0, value: null }],
      })
      expect(helpers.isCellReadOnly(book, { id: 'custom:42', isEditable: true })).toBe(false)
    })

    it('returns false for a custom column when the book has a non-null value for the field', () => {
      const book = makeBook({
        customMetadata: [{ fieldId: 42, key: 'award', label: 'Award', type: 'text', displayOrder: 0, value: 'Winner' }],
      })
      expect(helpers.isCellReadOnly(book, { id: 'custom:42', isEditable: true })).toBe(false)
    })

    it('returns true for a custom column with an invalid field ID format', () => {
      const book = makeBook({ customMetadata: [] })
      expect(helpers.isCellReadOnly(book, { id: 'custom:notanumber', isEditable: true })).toBe(true)
    })
  })

  describe('isMandatoryFieldEmpty', () => {
    it('returns true for empty title', () => {
      const book = makeBook({ title: '' })
      expect(helpers.isMandatoryFieldEmpty(book, 'title')).toBe(true)
    })

    it('returns false for non-empty title', () => {
      const book = makeBook({ title: 'Dune' })
      expect(helpers.isMandatoryFieldEmpty(book, 'title')).toBe(false)
    })

    it('returns true for empty authors array', () => {
      const book = makeBook({ authors: [] })
      expect(helpers.isMandatoryFieldEmpty(book, 'authors')).toBe(true)
    })

    it('returns false for non-empty authors', () => {
      const book = makeBook({ authors: ['Frank Herbert'] })
      expect(helpers.isMandatoryFieldEmpty(book, 'authors')).toBe(false)
    })

    it('returns false for non-mandatory columns', () => {
      const book = makeBook({ rating: null })
      expect(helpers.isMandatoryFieldEmpty(book, 'rating')).toBe(false)
    })
  })

  describe('isBookFileMissing', () => {
    it('returns true for status missing', () => {
      expect(helpers.isBookFileMissing(makeBook({ status: 'missing' }))).toBe(true)
    })

    it('returns false for status present', () => {
      expect(helpers.isBookFileMissing(makeBook({ status: 'present' }))).toBe(false)
    })
  })

  describe('getPinnedCellBackground', () => {
    it('returns base background for normal cell', () => {
      const book = makeBook({ title: 'Dune' })
      const bg = helpers.getPinnedCellBackground(book, 'title', false)
      expect(bg).toBe('var(--background)')
    })

    it('returns primary tinted background for selected cell', () => {
      const book = makeBook({ title: 'Dune' })
      const bg = helpers.getPinnedCellBackground(book, 'title', true)
      expect(bg).toContain('var(--primary)')
    })

    it('returns amber tinted background for mandatory empty cell when not selected', () => {
      const book = makeBook({ title: '' })
      const bg = helpers.getPinnedCellBackground(book, 'title', false)
      expect(bg).toContain('oklch')
    })

    it('returns combined background for selected + mandatory empty cell', () => {
      const book = makeBook({ title: '' })
      const bg = helpers.getPinnedCellBackground(book, 'title', true)
      expect(bg).toContain('var(--primary)')
      expect(bg).toContain('oklch')
    })
  })
})

describe('useTableCellHelpers with custom columnMapGetter', () => {
  it('getCellValue uses the custom map when provided', () => {
    const customAccessor = vi.fn<(book: BookCard) => unknown>(() => 'custom-value')
    const customMap = new Map([
      [
        'custom:42',
        {
          id: 'custom:42',
          header: 'My Field',
          cellType: 'text' as const,
          isEditable: true,
          sortField: null,
          defaultWidth: 160,
          minWidth: 80,
          defaultVisible: false,
          pinned: null,
          accessor: customAccessor,
        },
      ],
    ])

    const helpers = useTableCellHelpers(
      makeMockLocks(),
      () => false,
      () => customMap as never,
    )
    const book = makeBook()
    expect(helpers.getCellValue(book, 'custom:42')).toBe('custom-value')
    expect(customAccessor).toHaveBeenCalledWith(book)
  })

  it('getCellValue falls back to static map when no getter provided', () => {
    const helpers = useTableCellHelpers(makeMockLocks(), () => false)
    const book = makeBook({ title: 'Dune' })
    expect(helpers.getCellValue(book, 'title')).toBe('Dune')
  })

  it('getCellValue returns null for a custom column not in the custom map', () => {
    const customMap = new Map()
    const helpers = useTableCellHelpers(
      makeMockLocks(),
      () => false,
      () => customMap as never,
    )
    const book = makeBook()
    expect(helpers.getCellValue(book, 'custom:99')).toBeNull()
  })

  it('isCellLocked always returns false for custom columns (no lockField)', () => {
    const helpers = useTableCellHelpers(
      makeMockLocks({ isLocked: vi.fn<(bookId: number, field: BookMetadataLockField) => boolean>(() => true) }),
      () => false,
    )
    expect(helpers.isCellLocked(makeBook(), 'custom:42')).toBe(false)
  })
})
