import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { computed, defineComponent, h, nextTick, reactive } from 'vue'
import type { ReadingTimelineDay } from '@bookorbit/types'
import {
  dialogButton,
  dialogError,
  dialogOpen,
  dialogText,
  dialogTitle,
  pressEscape,
  submitDialog,
} from '@/features/book/components/session/__tests__/dialog'
import type * as HistoryExport from '@/features/reading-history/lib/history-export'
import { activateI18nLocale } from '@/i18n'
import TimelineExportDialog from '../components/TimelineExportDialog.vue'
import { provideTimeline } from '../lib/timeline-context'
import { TIMELINE_EXPORT_MAX } from '../lib/timeline-export'
import { book, dayOf, session, sitting } from './fixtures'

const mocks = vi.hoisted(() => ({
  api: vi.fn<(url: string, init: { signal?: AbortSignal }) => Promise<Response>>(),
  saveBlob: vi.fn<(blob: Blob, fileName: string) => void>(),
  success: vi.fn<(text: string) => void>(),
  warning: vi.fn<(text: string) => void>(),
}))

vi.mock('@/lib/api', () => ({ api: mocks.api }))
vi.mock('@/features/reading-history/lib/history-export', async (original) => ({
  ...(await original<typeof HistoryExport>()),
  saveBlob: mocks.saveBlob,
}))
vi.mock('vue-sonner', () => ({ toast: { success: mocks.success, warning: mocks.warning } }))

const FILTERS = { libraryId: 3, search: '', bookId: null, medium: null, device: null }

function answerWith(days: ReadingTimelineDay[], nextCursor: string | null = null) {
  return Response.json({ timezone: 'UTC', days, books: [book(10, 'Dune')], nextCursor })
}

async function mountExport(options: { days?: number; filtered?: boolean } = {}) {
  const props = reactive({ open: true, days: options.days ?? 2 })
  const Page = defineComponent({
    setup() {
      provideTimeline({
        timezone: computed(() => 'America/New_York'),
        today: computed(() => '2026-12-21'),
        oneBook: computed(() => false),
        filtered: computed(() => options.filtered ?? false),
        bookOf: () => null,
        isOpen: () => false,
        toggle: () => {},
        showOnlyBook: () => {},
        edit: () => {},
      })
      return () =>
        h(TimelineExportDialog, { filters: FILTERS, order: 'oldest', ...props, 'onUpdate:open': (open: boolean) => Object.assign(props, { open }) })
    },
  })
  const wrapper = mount(Page, { attachTo: document.body })
  await nextTick()
  return { wrapper, props }
}

async function savedFile() {
  const [blob, name] = mocks.saveBlob.mock.calls[0]!
  return { name, type: blob.type, text: await blob.text() }
}

enableAutoUnmount(afterEach)

beforeEach(() => {
  activateI18nLocale('en')
  vi.resetAllMocks()
  mocks.api.mockImplementation(async () => answerWith([dayOf('2026-12-20', { sittings: [sitting()] })]))
})

describe('TimelineExportDialog', () => {
  it('says what the file will hold and how much at most', async () => {
    await mountExport({ days: 1284 })
    expect(dialogTitle()).toBe('Export')
    expect(dialogText()).toContain('1,284 days, one line per session. Up to 50,000 lines.')
  })

  it('says so when filters leave days out', async () => {
    await mountExport({ days: 1, filtered: true })
    expect(dialogText()).toContain('1 day with the current filters, one line per session. Up to 50,000 lines.')
  })

  it('saves the filtered days as a CSV named after today, says how many, and closes', async () => {
    await mountExport()
    expect(dialogButton('CSV').attributes('aria-pressed')).toBe('true')
    await submitDialog()
    await flushPromises()

    const { searchParams } = new URL(mocks.api.mock.calls[0]![0], 'http://localhost')
    expect(Object.fromEntries(searchParams)).toMatchObject({ libraryId: '3', order: 'oldest' })
    const { name, type, text } = await savedFile()
    expect(name).toBe('reading-timeline-2026-12-21.csv')
    expect(type).toBe('text/csv;charset=utf-8')
    expect(text.split('\n')[0]).toMatch(/^day,started_at,/)
    expect(text.split('\n')[1]).toMatch(/^2026-12-20,2026-12-20T07:42:00.000Z,/)
    expect(mocks.success.mock.calls).toEqual([['Exported 1 session']])
    expect(dialogOpen()).toBe(false)
  })

  it('saves JSON when that is picked', async () => {
    await mountExport()
    await dialogButton('JSON').trigger('click')
    expect(dialogButton('JSON').attributes('aria-pressed')).toBe('true')
    expect(dialogButton('CSV').attributes('aria-pressed')).toBe('false')
    await submitDialog()
    await flushPromises()
    const { name, type, text } = await savedFile()
    expect(name).toBe('reading-timeline-2026-12-21.json')
    expect(type).toBe('application/json;charset=utf-8')
    expect(JSON.parse(text)).toHaveLength(1)
  })

  it('counts the days while it works, and cannot be started twice', async () => {
    let answer: (response: Response) => void = () => {}
    mocks.api
      .mockImplementationOnce(async () => answerWith([dayOf('2026-12-19', { sittings: [sitting()] })], '2026-12-19'))
      .mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
    await mountExport()
    await submitDialog()
    await flushPromises()
    expect(dialogButton(/^Preparing/).text()).toBe('Preparing day 1 of 2')
    expect(dialogButton(/^Preparing/).attributes('disabled')).toBeDefined()

    await submitDialog()
    expect(mocks.api).toHaveBeenCalledTimes(2)
    expect(mocks.saveBlob).not.toHaveBeenCalled()

    answer(answerWith([dayOf('2026-12-20', { sittings: [sitting({ sessions: [session({ id: 2 }), session({ id: 3 })] })] })]))
    await flushPromises()
    expect(mocks.saveBlob).toHaveBeenCalledOnce()
    expect(mocks.success.mock.calls).toEqual([['Exported 3 sessions']])
  })

  it.each([
    ['Cancel', () => dialogButton('Cancel').trigger('click')],
    ['Escape', pressEscape],
  ])('stops with %s while it works, and starts over when opened again', async (_how, stop) => {
    let signal: AbortSignal | undefined
    mocks.api.mockImplementationOnce((_url, init) => {
      signal = init.signal
      return new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(init.signal!.reason as Error)))
    })
    const { props } = await mountExport()
    await submitDialog()
    await stop()
    await flushPromises()
    expect(dialogOpen()).toBe(false)
    expect(signal?.aborted).toBe(true)
    expect(mocks.saveBlob).not.toHaveBeenCalled()

    props.open = true
    await nextTick()
    expect(dialogError()).toBeNull()
    await submitDialog()
    await flushPromises()
    expect(mocks.saveBlob).toHaveBeenCalledOnce()
  })

  it('says the file is cut when there is more than fits', async () => {
    const many = Array.from({ length: TIMELINE_EXPORT_MAX + 1 }, (_, index) => session({ id: index + 1 }))
    mocks.api.mockImplementation(async () => answerWith([dayOf('2026-12-20', { sittings: [sitting({ sessions: many })] })]))
    await mountExport()
    await submitDialog()
    await vi.waitFor(() => expect(mocks.saveBlob).toHaveBeenCalledOnce())
    expect(mocks.warning.mock.calls).toEqual([['The file holds the first 50,000 sessions. Filter the days to export the rest.']])
    expect(mocks.success).not.toHaveBeenCalled()
  })

  it('saves nothing after a failure, says so, and works on the next try', async () => {
    mocks.api.mockImplementationOnce(async () => new Response(null, { status: 500 }))
    await mountExport()
    await submitDialog()
    await flushPromises()
    expect(dialogError()).toBe('The days could not be exported. Try again.')
    expect(mocks.saveBlob).not.toHaveBeenCalled()
    expect(dialogButton('Export').attributes('disabled')).toBeUndefined()

    await submitDialog()
    await flushPromises()
    expect(mocks.saveBlob).toHaveBeenCalledOnce()
    expect(dialogOpen()).toBe(false)
  })

  it('forgets the failure when it is opened again', async () => {
    mocks.api.mockImplementationOnce(async () => new Response(null, { status: 500 }))
    const { props } = await mountExport()
    await submitDialog()
    await flushPromises()
    await dialogButton('Cancel').trigger('click')
    props.open = true
    await nextTick()
    expect(dialogError()).toBeNull()
  })

  it('has nothing to export without days', async () => {
    await mountExport({ days: 0 })
    expect(dialogButton('Export').attributes('disabled')).toBeDefined()
  })

  it('stops when the page is left, and saves nothing', async () => {
    let signal: AbortSignal | undefined
    mocks.api.mockImplementation((_url, init) => {
      signal = init.signal
      return new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(init.signal!.reason as Error)))
    })
    const { wrapper } = await mountExport()
    await submitDialog()
    wrapper.unmount()
    await flushPromises()
    expect(signal?.aborted).toBe(true)
    expect(mocks.saveBlob).not.toHaveBeenCalled()
  })
})
