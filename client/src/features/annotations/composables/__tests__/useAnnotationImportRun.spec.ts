import { flushPromises } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AnnotationImportRequest, AnnotationImportResult } from '@bookorbit/types'
import { setI18nLocale } from '@/i18n'
import * as importApi from '../../api/annotation-import.api'
import { useAnnotationImportRun } from '../useAnnotationImportRun'

const mocks = vi.hoisted(() => ({
  toast: {
    loading: vi.fn<(message: string, options?: object) => string>(() => 'import'),
    success: vi.fn<(message: string, options?: object) => void>(),
    error: vi.fn<(message: string, options?: object) => void>(),
  },
  router: { currentRoute: { value: { name: 'dashboard' } }, push: vi.fn<(to: object) => Promise<void>>() },
}))
vi.mock('vue-sonner', () => ({ toast: mocks.toast }))
vi.mock('@/router', () => ({ default: mocks.router }))
vi.mock('../../api/annotation-import.api')
const importBook = vi.mocked(importApi.importBookHighlights)

const request = (bookId: number): AnnotationImportRequest => ({ bookId, rows: [], restoreDeleted: false })
const result = (bookId: number, values: Partial<AnnotationImportResult> = {}): AnnotationImportResult => ({
  bookId,
  added: 3,
  restored: 0,
  unchanged: 0,
  unplaced: 0,
  ...values,
})

describe('useAnnotationImportRun', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    mocks.router.currentRoute.value = { name: 'dashboard' }
    await setI18nLocale('en')
  })

  it('imports one book after another in a single message, then says how it went', async () => {
    const { run, running, finished } = useAnnotationImportRun()
    const before = finished.value
    importBook.mockImplementation(async ({ bookId }) => (bookId === 1 ? result(1, { restored: 1 }) : result(2, { added: 0, unchanged: 3 })))

    const done = run([request(1), request(2)])
    expect(running.value).toBe(true)
    expect(mocks.toast.loading).toHaveBeenLastCalledWith('Importing highlights', { description: '0 of 2 books' })
    await done

    expect(mocks.toast.loading).toHaveBeenLastCalledWith('Importing highlights', { id: 'import', description: '1 of 2 books' })
    expect(mocks.toast.success).toHaveBeenCalledWith('Imported 4 highlights', { id: 'import', description: 'From 1 book.' })
    expect([running.value, finished.value]).toEqual([false, before + 1])
  })

  it('does not start a second import while one is going', async () => {
    const { run } = useAnnotationImportRun()
    importBook.mockResolvedValue(result(1))

    await Promise.all([run([request(1)]), run([request(2)])])

    expect(importBook).toHaveBeenCalledOnce()
  })

  it('offers the highlights without a place, on the page that shows them or by going there', async () => {
    const { run, reviewAsked } = useAnnotationImportRun()
    importBook.mockResolvedValue(result(1, { unplaced: 2 }))
    await run([request(1)])

    const options = mocks.toast.success.mock.calls[0]![1] as { description: string; action: { label: string; onClick: () => void } }
    expect(options.description).toBe('From 1 book. 2 have no place in their book.')
    expect(options.action.label).toBe('Review them')

    options.action.onClick()
    await vi.waitFor(() => expect(mocks.router.push).toHaveBeenCalledWith({ name: 'annotations', query: { review: '1', origin: 'import' } }))

    const before = reviewAsked.value
    mocks.router.currentRoute.value = { name: 'annotations' }
    options.action.onClick()
    await vi.waitFor(() => expect(reviewAsked.value).toBe(before + 1))
    expect(mocks.router.push).toHaveBeenCalledOnce()
  })

  it('stops at the first failure and says that the same file can be imported again', async () => {
    const { run, running, finished } = useAnnotationImportRun()
    const before = finished.value
    importBook.mockResolvedValueOnce(result(1)).mockRejectedValueOnce(new Error('offline'))

    await run([request(1), request(2), request(3)])
    await flushPromises()

    expect(importBook).toHaveBeenCalledTimes(2)
    expect(mocks.toast.error).toHaveBeenCalledWith('The import stopped after 3 highlights', {
      id: 'import',
      description: 'Import the same file again to add the rest. Nothing is added twice.',
      duration: 12_000,
    })
    expect([running.value, finished.value]).toEqual([false, before + 1])
  })
})
