import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { BOOK_GENERATION_MAX, type BookGenerationRun } from '@bookorbit/types'
import { activateI18nLocale } from '@/i18n'
import { api } from '@/lib/api'
import BookGenerationDialog from './BookGenerationDialog.vue'

vi.mock('@/lib/api', () => ({ api: vi.fn<typeof api>() }))

const base = '/api/v1/books/generation'
const runId = '11111111-1111-4111-8111-111111111111'
const request = vi.mocked(api)

const run: BookGenerationRun = {
  id: runId,
  kind: 'book-story-guide',
  status: 'completed',
  total: 2,
  processed: 2,
  queued: 1,
  skipped: 1,
  failed: 0,
  issues: [{ bookId: 2, title: 'Already Built', reason: 'already-guide' }],
}

function open(selection: NonNullable<InstanceType<typeof BookGenerationDialog>['$props']['selection']>) {
  return mount(BookGenerationDialog, {
    props: { selection },
    attachTo: document.body,
    global: { stubs: { RouterLink: { template: '<a><slot /></a>' } } },
  })
}

function button(text: string) {
  return [...document.querySelectorAll('button')].find((element) => element.textContent?.trim() === text)
}

describe('BookGenerationDialog', () => {
  enableAutoUnmount(afterEach)
  beforeAll(() => activateI18nLocale('en'))
  beforeEach(() => request.mockReset())

  it('uses saved highlighting and queues the selected books once from the read-aloud dialog', async () => {
    const readRun: BookGenerationRun = {
      ...run,
      kind: 'book-read-aloud',
      issues: [{ bookId: 2, title: 'The Atlas Without Audio', reason: 'no_audiobook' }],
    }
    request.mockResolvedValueOnce(Response.json({ settings: { defaultLanguage: 'de', defaultGranularity: 'word' } }))
    request.mockResolvedValueOnce(Response.json(readRun))
    request.mockResolvedValueOnce(Response.json(readRun))

    open({ kind: 'book-read-aloud', bookIds: [1, 2], opener: null })
    await flushPromises()
    expect(document.querySelector<HTMLSelectElement>('select[id$="-highlighting"]')?.value).toBe('word')
    expect(request).toHaveBeenCalledTimes(1)
    const queue = button('Queue read-alouds')!
    queue.click()
    queue.click()
    await flushPromises()

    expect(request).toHaveBeenCalledTimes(3)
    const [url, init] = request.mock.calls[1]!
    expect(url).toBe(`${base}/read-aloud`)
    expect(JSON.parse(String(init?.body))).toEqual({ bookIds: [1, 2], granularity: 'word', fallbackLanguage: 'de' })
    expect(document.querySelector('[role="dialog"] li')?.textContent).toContain('No audiobook tracks on this book.')
  })

  it('queues read-alouds without a new file, with their highlighting, and says when a book already has one', async () => {
    const syncRun: BookGenerationRun = { ...run, kind: 'book-read-aloud', issues: [{ bookId: 2, title: 'Dune', reason: 'already-aligned' }] }
    request.mockResolvedValueOnce(Response.json({ settings: { defaultLanguage: null, defaultGranularity: 'word' } }))
    request.mockImplementation(async () => Response.json(syncRun))

    open({ kind: 'book-read-aloud', bookIds: [1, 2], opener: null })
    await flushPromises()
    const output = document.querySelector<HTMLSelectElement>('select[id$="-output"]')!
    expect(output.value).toBe('read_along')
    output.value = 'sync_only'
    output.dispatchEvent(new Event('change', { bubbles: true }))
    await flushPromises()
    expect(document.querySelector<HTMLSelectElement>('select[id$="-highlighting"]')?.value).toBe('word')
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('no file is added')
    button('Queue read-alouds')!.click()
    await flushPromises()

    expect(JSON.parse(String(request.mock.calls[1]![1]?.body))).toEqual({
      bookIds: [1, 2],
      output: 'sync_only',
      granularity: 'word',
      fallbackLanguage: null,
    })
    expect(document.querySelector('[role="dialog"] li')?.textContent).toContain('The timings are already saved.')
  })

  it('explains missing story guide sources in the confirmation without queueing anything', async () => {
    request.mockResolvedValueOnce(Response.json({ selected: 2, skipped: 1, reasons: { 'no-story-text': 1 } }))
    open({ kind: 'book-story-guide', bookIds: [1, 2], opener: null })
    await flushPromises()
    expect(document.querySelector('[role="dialog"] li')?.textContent).toContain('No supported ebook file.')
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('can queue story guides while the estimate preview is pending and shows which book was skipped', async () => {
    request.mockImplementationOnce(() => new Promise(() => {}))
    request.mockResolvedValueOnce(Response.json(run))
    request.mockResolvedValueOnce(Response.json(run))

    open({ kind: 'book-story-guide', bookIds: [1, 2], opener: null })
    await flushPromises()
    expect(request.mock.calls.map(([url]) => url)).toEqual([`${base}/story-guides/preview`])

    button('Queue story guides')!.click()
    await flushPromises()

    expect(request.mock.calls.map(([url]) => url)).toEqual([`${base}/story-guides/preview`, `${base}/story-guides`, `${base}/${runId}`])
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('1 queued, 1 skipped, 0 failed')
    expect(document.querySelector('[role="dialog"] li')?.textContent).toContain('Already Built')
  })

  it('explains the explicit selection limit before requesting a preview', async () => {
    open({ kind: 'book-story-guide', bookIds: Array.from({ length: BOOK_GENERATION_MAX + 1 }, (_, index) => index + 1), opener: null })
    await flushPromises()
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(String(BOOK_GENERATION_MAX))
    expect(button('Queue story guides')).toBeUndefined()
    expect(request).not.toHaveBeenCalled()
  })
})
