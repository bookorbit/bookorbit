import { flushPromises } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ANNOTATION_IMPORT_MAX_FILE_BYTES,
  type AnnotationImportBook,
  type AnnotationImportCandidate,
  type AnnotationImportCheck,
  type AnnotationImportFile,
} from '@bookorbit/types'
import { setI18nLocale } from '@/i18n'
import { ApiError } from '@/lib/api-json'
import * as importApi from '../../api/annotation-import.api'
import { useAnnotationImportReview } from '../useAnnotationImportReview'

vi.mock('../../api/annotation-import.api')
const api = vi.mocked(importApi)

const ROW = { chapter: null, text: 'A passage of the book.', note: 'Mine', color: null, style: null, cfi: 'epubcfi(/6/4)', highlightedAt: null }
const candidate = (bookId: number): AnnotationImportCandidate => ({ bookId, title: `Book ${bookId}`, author: null, year: null, format: 'epub' })
const entry = (title: string, match: AnnotationImportBook['match'], candidates: AnnotationImportCandidate[]): AnnotationImportBook => ({
  title,
  author: null,
  isbn: null,
  match,
  candidates,
  rows: [ROW, { ...ROW, text: 'Another passage.', cfi: null }],
})
const result = (bookId: number, values: Partial<AnnotationImportCheck> = {}): AnnotationImportCheck => ({
  bookId,
  format: 'epub',
  searchable: true,
  added: 2,
  present: 0,
  deleted: 0,
  addedPlaced: 2,
  deletedPlaced: 0,
  ...values,
})
const FILE: AnnotationImportFile = {
  skippedRows: 1,
  books: [entry('Matched', 'isbn', [candidate(1)]), entry('Unknown', 'none', []), entry('Twice', 'several', [candidate(2), candidate(3)])],
}
const source = (size = 10) => Object.defineProperty(new File(['x'], 'mine.csv'), 'size', { value: size })

async function opened() {
  const review = useAnnotationImportReview()
  await review.open(source())
  return review
}

describe('useAnnotationImportReview', () => {
  beforeEach(async () => {
    vi.resetAllMocks()
    await setI18nLocale('en')
    api.readImportFile.mockResolvedValue(FILE)
    api.checkImportBook.mockImplementation(async ({ bookId }) => result(bookId))
  })

  it('looks through the matched books before the review opens, sending only what finding a place needs', async () => {
    const review = await opened()

    expect(review.step.value).toBe('review')
    expect(api.checkImportBook).toHaveBeenCalledOnce()
    expect(api.checkImportBook.mock.calls[0]![0]).toEqual({
      bookId: 1,
      rows: [
        { text: 'A passage of the book.', cfi: 'epubcfi(/6/4)' },
        { text: 'Another passage.', cfi: null },
      ],
    })
    expect(review.shownRows.value.map((row) => [row.file.title, row.status])).toEqual([
      ['Unknown', 'need'],
      ['Twice', 'need'],
      ['Matched', 'ready'],
    ])
    expect(review.summary.value).toEqual({ highlights: 2, books: 1, withoutPlace: 0, withoutMatch: 2 })
  })

  it('keeps a row in place when it is answered, and imports the whole rows of every chosen book', async () => {
    const review = await opened()

    await review.choose(2, candidate(3))
    review.skip(1)

    expect(review.shownRows.value.map((row) => [row.file.title, row.status])).toEqual([
      ['Unknown', 'skip'],
      ['Twice', 'ready'],
      ['Matched', 'ready'],
    ])
    expect(review.requests()).toEqual([
      { bookId: 1, rows: FILE.books[0]!.rows, restoreDeleted: false },
      { bookId: 3, rows: FILE.books[2]!.rows, restoreDeleted: false },
    ])
  })

  it('falls back to every row once the picked filter has none left', async () => {
    const review = await opened()
    review.filter.value = 'need'
    expect(review.shownRows.value).toHaveLength(2)

    review.skip(1)
    review.skip(2)

    expect(review.activeFilter.value).toBe('all')
    expect(review.shownRows.value).toHaveLength(3)
  })

  it('imports a book whose highlights were all deleted only when they are brought back', async () => {
    api.checkImportBook.mockImplementation(async ({ bookId }) => result(bookId, { added: 0, addedPlaced: 0, deleted: 2, deletedPlaced: 2 }))
    const review = await opened()
    expect(review.totals.value.deleted).toBe(2)
    expect(review.requests()).toEqual([])

    review.restore.value = true

    expect(review.requests()).toEqual([{ bookId: 1, rows: FILE.books[0]!.rows, restoreDeleted: true }])
  })

  it('asks about the same book once, and again after it failed', async () => {
    const review = await opened()
    api.checkImportBook.mockRejectedValueOnce(new Error('offline'))

    await review.choose(1, candidate(5))
    expect(review.rows.value[1]!.status).toBe('need')

    await Promise.all([review.choose(1, candidate(5)), review.checkBook(1, 5)])
    expect(review.rows.value[1]!.status).toBe('ready')
    expect(api.checkImportBook).toHaveBeenCalledTimes(3)
  })

  it('asks for another book when a matched one is gone by now', async () => {
    api.checkImportBook.mockRejectedValue(new ApiError('Not found', 404, null, null))
    const review = await opened()

    expect(review.step.value).toBe('review')
    expect(review.rows.value[0]!.status).toBe('need')
  })

  it('goes back to choosing a file, with the reason, when the file or a check fails', async () => {
    const review = useAnnotationImportReview()
    api.readImportFile.mockRejectedValueOnce(new ApiError('The file needs a book and a text column.', 400, 'ANNOTATION_IMPORT_MISSING_COLUMNS', null))
    await review.open(source())
    expect([review.step.value, review.error.value]).toEqual(['file', 'The file needs a book and a text column.'])

    api.checkImportBook.mockRejectedValueOnce(new ApiError('Broken', 500, null, null))
    await review.open(source())
    expect([review.step.value, review.error.value]).toEqual(['file', 'The file could not be read. Try again.'])

    await review.open(source())
    expect([review.step.value, review.error.value]).toEqual(['review', null])
  })

  it('refuses a file that is too large without sending it', async () => {
    const review = useAnnotationImportReview()
    await review.open(source(ANNOTATION_IMPORT_MAX_FILE_BYTES + 1))

    expect(review.error.value).toBe('The file is larger than 5 MB.')
    expect(api.readImportFile).not.toHaveBeenCalled()
  })

  it('drops an answer that arrives after it was cancelled', async () => {
    let answer: (file: AnnotationImportFile) => void = () => {}
    api.readImportFile.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
    const review = useAnnotationImportReview()
    void review.open(source())
    expect(review.step.value).toBe('working')

    review.reset()
    answer(FILE)
    await flushPromises()

    expect(review.step.value).toBe('file')
    expect(review.file.value).toBeNull()
    expect(api.checkImportBook).not.toHaveBeenCalled()
  })
})
