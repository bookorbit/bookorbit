import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { computed, defineComponent, h, nextTick } from 'vue'
import type { ReadingStatsDevice } from '@bookorbit/types'
import {
  dialogButton,
  dialogOpen,
  dialogText,
  dialogTitle,
  field,
  hasDialogButton,
  hasField,
  noteOf,
  sessionBook,
  submitDialog,
} from '@/features/book/components/session/__tests__/dialog'
import type { SessionBook } from '@/features/book/lib/session-book'
import { activateI18nLocale } from '@/i18n'
import { setClockFormat } from '@/i18n/clock-format'
import type * as Api from '@/lib/api'
import TimelineEditDialogs from '../components/TimelineEditDialogs.vue'
import { useSessionEditing, type SessionEdit } from '../composables/useSessionEditing'
import { provideTimeline } from '../lib/timeline-context'
import { book, session, sitting } from './fixtures'

const mocks = vi.hoisted(() => ({ api: vi.fn<(url: string, init?: RequestInit) => Promise<Response>>() }))

vi.mock('@/lib/api', async (original) => ({ ...(await original<typeof Api>()), api: mocks.api }))

const BOOKS = new Map([[10, book(10, 'Dune', { pageCount: 400 })]])
const EMMA = sessionBook(11, 'Emma')

/** The dialogs as the page holds them, with the books it has loaded. */
function mountDialogs(props: { book?: SessionBook | null; recent?: SessionBook[] } = {}, timezone = 'UTC') {
  const saved = vi.fn<(change: SessionEdit, startedAt: string | null) => void>()
  const editor = useSessionEditing(saved)
  const Page = defineComponent({
    setup() {
      provideTimeline({
        timezone: computed(() => timezone),
        today: computed(() => '2026-12-21'),
        oneBook: computed(() => false),
        filtered: computed(() => false),
        bookOf: (id) => BOOKS.get(id ?? 0) ?? null,
        isOpen: () => false,
        toggle: () => {},
        showOnlyBook: () => {},
        edit: editor.begin,
      })
      return () => h(TimelineEditDialogs, { editor, book: null, recent: [], ...props })
    },
  })
  mount(Page, { attachTo: document.body })
  const begin = async (edit: SessionEdit) => {
    editor.begin(edit)
    await nextTick()
  }
  return { begin, saved }
}

const requests = () => mocks.api.mock.calls.map(([url, init]) => [init?.method, url, JSON.parse(init?.body as string) as unknown])

enableAutoUnmount(afterEach)

beforeEach(() => {
  activateI18nLocale('en')
  setClockFormat(null)
  vi.setSystemTime('2026-12-21T14:07:30.000Z')
  mocks.api.mockReset()
  mocks.api.mockImplementation(async () => Response.json({ id: 1, startedAt: '2026-12-18T20:00:00.000Z' }))
})

afterEach(() => {
  setClockFormat(null)
  vi.useRealTimers()
})

describe('TimelineEditDialogs', () => {
  it('shows nothing until something is begun', () => {
    mountDialogs()
    expect(dialogOpen()).toBe(false)
  })

  it('adds a session to a book chosen in the dialog, on the day it was opened from', async () => {
    const { begin, saved } = mountDialogs({ recent: [EMMA] })
    await begin({ kind: 'add', day: '2026-12-18' })
    expect(dialogTitle()).toBe('Add session')
    expect(field('Date').element.value).toBe('2026-12-18')

    await dialogButton(/Emma/).trigger('click')
    await submitDialog()
    await flushPromises()
    expect(requests()).toEqual([['POST', '/api/v1/books/11/sessions', { startedAt: '2026-12-18T20:00:00.000Z', durationMinutes: 30 }]])
    expect(dialogOpen()).toBe(false)
    expect(saved).toHaveBeenCalledOnce()
  })

  it('does not ask for the book while the page shows one book only', async () => {
    const { begin } = mountDialogs({ book: EMMA, recent: [EMMA] })
    await begin({ kind: 'add', day: null })
    expect(hasField('Book')).toBe(false)
    expect(dialogText()).toContain('Emma')
    expect(field('Date').element.value).toBe('2026-12-21')
    await submitDialog()
    expect(requests()[0]![1]).toBe('/api/v1/books/11/sessions')
  })

  it('takes the day of each opening', async () => {
    const { begin } = mountDialogs({ book: EMMA })
    await begin({ kind: 'add', day: '2026-12-18' })
    await dialogButton('Cancel').trigger('click')
    await begin({ kind: 'add', day: '2026-12-11' })
    expect(field('Date').element.value).toBe('2026-12-11')
  })

  it('changes one piece of a sitting, on its own values', async () => {
    const pieces = [session({ id: 7 }), session({ id: 8, startedAt: '2026-12-20T09:00:00.000Z', durationSeconds: 900, endProgress: 60 })]
    const { begin } = mountDialogs()
    await begin({ kind: 'edit', sitting: sitting({ sessions: pieces }), session: pieces[1]! })
    expect(dialogTitle()).toBe('Edit session')
    expect(dialogText()).toContain('Dune')
    expect(field('Started at').element.value).toBe('09:00')
    expect(field('Minutes').element.value).toBe('15')
    expect(field('Progress at the end').element.value).toBe('60')

    await dialogButton('Page').trigger('click')
    expect(field('Pages in this copy').element.value).toBe('400')
    await field('Page').setValue('300')
    await submitDialog()
    expect(requests()).toEqual([['PATCH', '/api/v1/books/10/sessions/8', { endProgress: 75 }]])
  })

  it('shows the values of the next session when another one is edited', async () => {
    const { begin } = mountDialogs()
    const first = sitting()
    await begin({ kind: 'edit', sitting: first, session: first.sessions[0]! })
    await field('Minutes').setValue('5')
    await dialogButton('Cancel').trigger('click')

    const next = sitting({ sessions: [session({ id: 9, durationSeconds: 1500, endProgress: null })] })
    await begin({ kind: 'edit', sitting: next, session: next.sessions[0]! })
    expect(field('Minutes').element.value).toBe('25')
    expect(field('Progress at the end').element.value).toBe('')
  })

  it.each([
    ['kobo', 'Kobo'],
    ['koreader', 'KOReader'],
    ['ios', 'iPhone and iPad'],
    ['watchos', 'Apple Watch'],
  ] as [ReadingStatsDevice, string][])('names %s as the device that may send the session again', async (device, name) => {
    const { begin } = mountDialogs()
    await begin({ kind: 'edit', sitting: sitting(), session: session({ device }) })
    expect(noteOf('Progress at the end')).toBe(`Came from ${name}. This change stays, even when the device syncs again.`)
  })

  it.each(['manual', 'web', 'unknown'] as const)('names no device for a session from %s', async (device) => {
    const { begin } = mountDialogs()
    await begin({ kind: 'edit', sitting: sitting(), session: session({ device }) })
    expect(noteOf('Progress at the end')).not.toContain('Came from')
  })

  it('has no pages for a listening sitting', async () => {
    const { begin } = mountDialogs()
    await begin({ kind: 'edit', sitting: sitting({ medium: 'listening' }), session: session() })
    expect(hasDialogButton('Page')).toBe(false)
  })

  it('moves a sitting as a whole, in the zone of the page', async () => {
    const { begin } = mountDialogs({}, 'America/New_York')
    await begin({ kind: 'move', sitting: sitting({ sessions: [session({ id: 7 }), session({ id: 8 })] }) })
    expect(dialogTitle()).toBe('Move sitting')
    expect(dialogText()).toContain('Dune')
    await field('Date').setValue('2026-12-18')
    await submitDialog()
    expect(requests()).toEqual([['POST', '/api/v1/books/10/sessions/move', { sessionIds: [7, 8], startedAt: '2026-12-18T07:42:00.000Z' }]])
  })

  it('deletes a sitting as a whole once that is confirmed', async () => {
    const { begin, saved } = mountDialogs()
    await begin({ kind: 'delete', sitting: sitting({ sessions: [session({ id: 7 }), session({ id: 8 })] }) })
    expect(dialogTitle()).toBe('Delete sitting?')
    expect(mocks.api).not.toHaveBeenCalled()

    await submitDialog()
    await flushPromises()
    expect(requests()).toEqual([['POST', '/api/v1/books/10/sessions/delete', { sessionIds: [7, 8] }]])
    expect(dialogOpen()).toBe(false)
    expect(saved).toHaveBeenCalledOnce()
  })
})
