import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount, RouterLinkStub } from '@vue/test-utils'
import { defineComponent, h, onMounted } from 'vue'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import type { ReadingTimelineDay, ReadingTimelineSitting } from '@bookorbit/types'
import {
  dialogButton,
  dialogError,
  dialogOpen,
  dialogText,
  dialogTitle,
  field,
  hasField,
  submitDialog,
} from '@/features/book/components/session/__tests__/dialog'
import { resetLibraries } from '@/features/library/composables/useLibraries'
import { activateI18nLocale } from '@/i18n'
import { setClockFormat } from '@/i18n/clock-format'
import type * as Api from '@/lib/api'
import TimelineDaySection from '../components/TimelineDaySection.vue'
import type { TimelineRow } from '../lib/timeline-rows'
import TimelineView from '../views/TimelineView.vue'
import { book, button, calendarOf, dayOf, findButton, nameOf, session, sitting, textOf } from './fixtures'

interface Recorded {
  id: number
  bookId: number
  startedAt: string
  minutes: number
}

/** Stands in for the server: every session is a sitting of its own, on its UTC day. */
const server = {
  sessions: [] as Recorded[],
  titles: {} as Record<number, string>,
  refuse: false,
  down: false,
  more: false,
  reads: 0,
  gate: null as Promise<void> | null,
  asked: [] as string[],
}

const dayKey = ({ startedAt }: Recorded) => startedAt.slice(0, 10)
const endOf = ({ startedAt, minutes }: Recorded) => new Date(Date.parse(startedAt) + minutes * 60_000).toISOString()

function sittingOf(recorded: Recorded): ReadingTimelineSitting {
  const { id, bookId, startedAt, minutes } = recorded
  const span = { startedAt, endedAt: endOf(recorded) }
  const only = session({ id, ...span, durationSeconds: minutes * 60, secondsOnDay: minutes * 60 })
  return sitting({ key: String(id), bookId, ...span, seconds: minutes * 60, sessions: [only] })
}

function read(pathname: string, query: URLSearchParams): Response {
  const bookId = Number(query.get('bookId') ?? 0)
  const words = (query.get('search') ?? '').toLowerCase()
  const shown = server.sessions.filter(
    (entry) => (!bookId || entry.bookId === bookId) && (server.titles[entry.bookId] ?? '').toLowerCase().includes(words),
  )
  const keys = [...new Set(shown.map(dayKey))].sort()
  if (pathname.endsWith('/calendar')) return Response.json(calendarOf(keys, '2026-12-21'))
  const ordered = query.get('order') === 'newest' ? [...keys].reverse() : keys
  const start = query.get('cursor') ? ordered.indexOf(query.get('cursor')!) + 1 : 0
  const page = ordered.slice(start, start + Number(query.get('limit')))
  const days: ReadingTimelineDay[] = page.map((key) => {
    const sittings = shown.filter((entry) => dayKey(entry) === key).map(sittingOf)
    const more = server.more ? { sittings: 4, seconds: 600, ended: 0, bookIds: [] } : null
    return dayOf(key, { seconds: 600, readingSeconds: 600, sittings, more })
  })
  const books = [...new Set(shown.map((entry) => entry.bookId))].map((id) => book(id, server.titles[id] ?? `Book ${id}`))
  return Response.json({ timezone: 'UTC', days, books, nextCursor: start + page.length < ordered.length ? page.at(-1) : null })
}

function change(pathname: string, method: string, body: Record<string, unknown>): Response {
  if (server.refuse) return new Response(null, { status: 500 })
  const [, bookId, , last] = pathname.split('/').slice(3)
  const named = (body.sessionIds as number[] | undefined) ?? [Number(last)]
  if (last === 'delete') server.sessions = server.sessions.filter(({ id }) => !named.includes(id))
  else if (method === 'POST' && !last) {
    server.sessions.push({ id: 900, bookId: Number(bookId), startedAt: String(body.startedAt), minutes: Number(body.durationMinutes) })
    return Response.json({ id: 900, startedAt: body.startedAt })
  } else {
    for (const entry of server.sessions.filter(({ id }) => named.includes(id))) {
      if (body.startedAt) entry.startedAt = String(body.startedAt)
      if (body.durationSeconds) entry.minutes = Number(body.durationSeconds) / 60
    }
  }
  const changed = server.sessions.find(({ id }) => named.includes(id))
  return changed ? Response.json({ id: changed.id, startedAt: changed.startedAt }) : new Response(null, { status: 204 })
}

const mocks = vi.hoisted(() => ({
  success: vi.fn<(text: string) => void>(),
  error: vi.fn<(text: string) => void>(),
  user: { value: { id: 1 } as { id: number; publicDemo?: boolean } },
}))

vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof Api>()),
  api: async (url: string, init?: RequestInit) => {
    const { pathname, searchParams } = new URL(url, 'http://localhost')
    if (pathname === '/api/v1/libraries') return Response.json([{ id: 1, name: 'Novels' }])
    if (!init?.method) {
      server.reads++
      server.asked.push(`${pathname.split('/').at(-1)}?${searchParams.toString()}`)
      if (server.gate) await server.gate
      return server.down ? new Response(null, { status: 500 }) : read(pathname, searchParams)
    }
    return change(pathname, init.method, JSON.parse(init.body as string) as Record<string, unknown>)
  },
}))
vi.mock('vue-sonner', () => ({ toast: { success: mocks.success, error: mocks.error, warning: vi.fn<() => void>() } }))
vi.mock('@/features/auth/composables/useAuth', () => ({ useAuth: () => ({ user: mocks.user }) }))

/** Days the page asked the list to go to. */
let jumps: string[] = []

/** Draws every day: jsdom has no heights for the real list to choose from. Like that one, it reports only the first few as in view. */
const EveryDay = defineComponent({
  props: { rows: Array, days: Map, fullDays: Map, busyDays: Set, dayFailed: Function },
  emits: ['range', 'current', 'retry'],
  setup(props, { emit, expose }) {
    expose({ scrollToDay: (day: string) => jumps.push(day) })
    onMounted(() => emit('range', 0, 5))
    return () =>
      (props.rows as TimelineRow[]).flatMap((row) =>
        row.kind === 'day'
          ? [h(TimelineDaySection, { key: row.key, dayKey: row.day, day: (props.days!.get(row.day) as ReadingTimelineDay) ?? null, ...IDLE })]
          : [],
      )
  },
})
const IDLE = { fullDay: null, busy: false, failed: false, lines: 1, flash: false }

async function openPage(address = '/timeline') {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/timeline', name: 'reading-timeline', component: TimelineView },
      { path: '/history', name: 'reading-history', component: { template: '<p />' } },
    ],
  })
  await router.push(address)
  const wrapper = mount(RouterView, {
    global: {
      plugins: [router],
      stubs: { TimelineList: EveryDay, PageTitleRow: { template: '<header><slot name="actions" /></header>' }, RouterLink: RouterLinkStub },
    },
    attachTo: document.body,
  })
  await flushPromises()
  const days = () => wrapper.findAll('[data-day]').map((day) => day.attributes('data-day'))
  const openRow = async (title: string) => {
    await button(wrapper, new RegExp(`${title}.*48m|48m.*${title}`)).trigger('click')
  }
  return { wrapper, router, days, openRow }
}

async function submitAndSettle() {
  await submitDialog()
  await flushPromises()
}

const offered = () => [...document.querySelectorAll('[role="dialog"] li button b')].map((title) => title.textContent)

enableAutoUnmount(afterEach)

beforeEach(() => {
  activateI18nLocale('en')
  setClockFormat(null)
  vi.setSystemTime('2026-12-21T14:07:30.000Z')
  localStorage.clear()
  resetLibraries()
  mocks.success.mockReset()
  mocks.error.mockReset()
  jumps = []
  Object.assign(server, {
    sessions: [
      { id: 1, bookId: 10, startedAt: '2026-12-20T07:42:00.000Z', minutes: 48 },
      { id: 2, bookId: 11, startedAt: '2026-12-15T21:00:00.000Z', minutes: 48 },
    ],
    titles: { 10: 'Dune', 11: 'Emma' },
    refuse: false,
    down: false,
    more: false,
    reads: 0,
    gate: null,
    asked: [],
  })
})

afterEach(() => {
  setClockFormat(null)
  vi.useRealTimers()
})

describe('TimelineView adding a session', () => {
  it('is offered beside Export once the days are known', async () => {
    const { wrapper } = await openPage()
    expect(button(wrapper, 'Export').attributes('disabled')).toBeUndefined()
    expect(button(wrapper, 'Add session').attributes('disabled')).toBeUndefined()
    expect(dialogOpen()).toBe(false)
  })

  it('offers the books read lately, saves the one picked, and goes to its day', async () => {
    const { wrapper, days } = await openPage()
    await button(wrapper, 'Add session').trigger('click')
    expect(dialogText()).toContain('Read lately')
    expect(offered()).toEqual(['Dune', 'Emma'])

    await dialogButton(/Emma/).trigger('click')
    await field('Date').setValue('2026-12-18')
    await submitAndSettle()
    expect(dialogOpen()).toBe(false)
    expect(mocks.success.mock.calls).toEqual([['Session added']])
    expect(days()).toEqual(['2026-12-20', '2026-12-18', '2026-12-15'])
    expect(jumps).toEqual(['2026-12-18'])
  })

  it('offers no more than six books, each once', async () => {
    server.sessions = Array.from({ length: 16 }, (_, index) => ({
      id: index + 1,
      bookId: 20 + (index % 8),
      startedAt: `2026-12-${String(20 - Math.floor(index / 2)).padStart(2, '0')}T0${8 - (index % 2)}:00:00.000Z`,
      minutes: 48,
    }))
    const { wrapper } = await openPage()
    await button(wrapper, 'Add session').trigger('click')
    expect(offered()).toEqual(['Book 20', 'Book 21', 'Book 22', 'Book 23', 'Book 24', 'Book 25'])
  })

  it('does not call the books of the oldest days read lately when the list runs oldest first', async () => {
    server.sessions = Array.from({ length: 20 }, (_, index) => ({
      id: index + 1,
      bookId: 30 + index,
      startedAt: `2026-12-${String(index + 1).padStart(2, '0')}T08:00:00.000Z`,
      minutes: 48,
    }))
    const { wrapper } = await openPage('/timeline?order=oldest')
    await button(wrapper, 'Add session').trigger('click')
    await flushPromises()
    expect(offered()).toEqual([49, 48, 47, 46, 45, 44].map((id) => `Book ${id}`))
  })

  it('starts on the day whose button was pressed', async () => {
    const { wrapper } = await openPage()
    await button(wrapper, 'Add a session on December 15').trigger('click')
    expect(field('Date').element.value).toBe('2026-12-15')
    expect(field('Started at').element.value).toBe('20:00')
  })

  it('does not ask for the book while one book is shown', async () => {
    const { wrapper } = await openPage('/timeline?book=11')
    await button(wrapper, 'Add session').trigger('click')
    expect(hasField('Book')).toBe(false)
    expect(dialogText()).toContain('Emma')
  })

  it('is the way out of an empty page', async () => {
    server.sessions = []
    const { wrapper, days } = await openPage()
    expect(textOf(wrapper)).toContain('Nothing here yet')
    expect(textOf(wrapper)).toContain('Past reading can be added by hand.')
    expect(button(wrapper, 'Export').attributes('disabled')).toBeDefined()

    const inPage = wrapper.get('section').findAll('button')
    const add = inPage.find((candidate) => nameOf(candidate.element) === 'Add session')
    await add!.trigger('click')
    expect(dialogTitle()).toBe('Add session')
    expect(offered()).toEqual([])
    expect(dialogButton('Add').attributes('disabled')).toBeDefined()
    expect(days()).toEqual([])
  })
})

describe('TimelineView changing a sitting', () => {
  it('saves an edit, shows it in the open row, and stays where it is', async () => {
    const { wrapper, openRow } = await openPage()
    await openRow('Dune')
    await button(wrapper, 'Edit').trigger('click')
    await field('Minutes').setValue('20')
    await submitAndSettle()

    expect(mocks.success.mock.calls).toEqual([['Session changed']])
    expect(textOf(wrapper)).toContain('7:42 to 8:02 AM')
    expect(findButton(wrapper, 'Edit')).toBeDefined()
    expect(jumps).toEqual([])
  })

  it('goes along when an edit puts the session on another day', async () => {
    const { wrapper, days, openRow } = await openPage()
    await openRow('Dune')
    await button(wrapper, 'Edit').trigger('click')
    await field('Date').setValue('2026-12-10')
    await submitAndSettle()
    expect(days()).toEqual(['2026-12-15', '2026-12-10'])
    expect(jumps).toEqual(['2026-12-10'])
  })

  it('moves a sitting and goes along', async () => {
    const { wrapper, days, openRow } = await openPage()
    await openRow('Emma')
    await button(wrapper, 'Move').trigger('click')
    await field('Date').setValue('2026-12-17')
    await submitAndSettle()
    expect(mocks.success.mock.calls).toEqual([['Sitting moved']])
    expect(days()).toEqual(['2026-12-20', '2026-12-17'])
    expect(jumps).toEqual(['2026-12-17'])
  })

  it('deletes a sitting only once that is confirmed, and stays where it is', async () => {
    const { wrapper, days, openRow } = await openPage()
    await openRow('Emma')
    await button(wrapper, 'Delete').trigger('click')
    expect(days()).toEqual(['2026-12-20', '2026-12-15'])

    await submitAndSettle()
    expect(mocks.success.mock.calls).toEqual([['Sitting deleted']])
    expect(days()).toEqual(['2026-12-20'])
    expect(jumps).toEqual([])
  })

  it('keeps the dialog and the list as they are when the server refuses', async () => {
    const { wrapper, days, openRow } = await openPage()
    await openRow('Emma')
    await button(wrapper, 'Delete').trigger('click')
    server.refuse = true
    server.reads = 0
    await submitAndSettle()
    expect(dialogError()).not.toBeNull()
    expect(mocks.success).not.toHaveBeenCalled()
    expect(days()).toEqual(['2026-12-20', '2026-12-15'])
    expect(server.reads).toBe(0)
  })
})

describe('TimelineView export', () => {
  it('is for the days on the page', async () => {
    const { wrapper } = await openPage()
    await button(wrapper, 'Export').trigger('click')
    expect(dialogTitle()).toBe('Export')
    expect(dialogText()).toContain('2 days, one line per session.')
  })

  it('says so when filters narrow them', async () => {
    const { wrapper } = await openPage('/timeline?book=11')
    await button(wrapper, 'Export').trigger('click')
    expect(dialogText()).toContain('1 day with the current filters, one line per session.')
  })
})

describe('TimelineView opened by a link', () => {
  it('goes to the day it names once, and keeps the rest of the address', async () => {
    const { router } = await openPage('/timeline?day=2026-12-15&order=oldest&book=11')
    expect(jumps).toEqual(['2026-12-15'])
    expect(router.currentRoute.value.query).toEqual({ order: 'oldest', book: '11' })
  })

  it('goes to another day while the page is already open', async () => {
    const { router } = await openPage()
    expect(jumps).toEqual([])
    await router.push('/timeline?day=2026-12-15')
    await flushPromises()
    expect(jumps).toEqual(['2026-12-15'])
    expect(router.currentRoute.value.query).toEqual({})
  })
})

describe('TimelineView when the server is slow or silent', () => {
  it('says so when the rest of a day cannot be loaded, and folds the line again', async () => {
    server.more = true
    const { wrapper } = await openPage()
    server.down = true
    await button(wrapper, /more sittings/).trigger('click')
    await flushPromises()
    expect(mocks.error.mock.calls).toEqual([['This day could not be loaded.']])
    expect(button(wrapper, /more sittings/).attributes('aria-expanded')).toBe('false')
  })

  it('says so when a saved change cannot be shown yet', async () => {
    const { wrapper, openRow } = await openPage()
    await openRow('Dune')
    await button(wrapper, 'Delete').trigger('click')
    server.down = true
    await submitAndSettle()
    expect(mocks.success).toHaveBeenCalledOnce()
    expect(mocks.error.mock.calls).toEqual([['The timeline could not be loaded']])
  })

  it('does not tell a reader with a history that there is none while filters are cleared', async () => {
    const { wrapper } = await openPage('/timeline?search=nothing')
    let release = () => {}
    server.gate = new Promise((resolve) => (release = resolve))
    await button(wrapper, 'Clear filters').trigger('click')
    await flushPromises()
    expect(findButton(wrapper, 'Clear filters')).toBeDefined()
    expect(wrapper.text()).not.toContain('Nothing here yet')
    release()
    await flushPromises()
    expect(wrapper.findAll('[data-day]')).toHaveLength(2)
  })

  it('asks for one book at once and without the words it was found by', async () => {
    const { wrapper, openRow } = await openPage('/timeline?search=dune')
    await openRow('Dune')
    server.asked = []
    await button(wrapper, 'Only this book').trigger('click')
    await flushPromises()
    expect(server.asked).toEqual(['calendar?bookId=10', 'days?bookId=10&order=newest&limit=14'])
  })
})
