import { flushPromises, mount, RouterLinkStub } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ref, type Component } from 'vue'
import type {
  IncomingBook,
  PickForMeBook,
  WhereWereWeWidgetData,
  WidgetBook,
  WidgetBookInProgress,
  YourAuthor,
  YourSeriesEntry,
} from '@bookorbit/types'

import { i18n } from '@/i18n'
import GetStartedWidget from '../GetStartedWidget.vue'
import { useGoalEditor } from '../../../composables/useGoalEditor'
import MonthlyChallengeWidget from '../MonthlyChallengeWidget.vue'
import OnItsWayWidget from '../OnItsWayWidget.vue'
import PickForMeWidget from '../PickForMeWidget.vue'
import ReadingGoalWidget from '../ReadingGoalWidget.vue'
import ReadingStreakWidget from '../ReadingStreakWidget.vue'
import TimeToReadWidget from '../TimeToReadWidget.vue'
import WhereWereWeWidget from '../WhereWereWeWidget.vue'
import YourAuthorsWidget from '../YourAuthorsWidget.vue'
import YourSeriesWidget from '../YourSeriesWidget.vue'
import YourWeekWidget from '../YourWeekWidget.vue'

const api = vi.hoisted(() => ({
  fetchMonthlyChallenge: vi.fn<() => Promise<unknown>>(),
  fetchPickForMe: vi.fn<() => Promise<unknown>>(),
  fetchReadingGoal: vi.fn<() => Promise<unknown>>(),
  fetchReadingStreak: vi.fn<() => Promise<unknown>>(),
  fetchTimeToRead: vi.fn<() => Promise<unknown>>(),
  fetchWhereWereWe: vi.fn<() => Promise<unknown>>(),
  fetchYourAuthors: vi.fn<() => Promise<unknown>>(),
  fetchYourSeries: vi.fn<() => Promise<unknown>>(),
  fetchYourWeek: vi.fn<() => Promise<unknown>>(),
}))
const saveReadingGoal = vi.hoisted(() => vi.fn<(goal: number) => Promise<void>>())
const permissions = vi.hoisted(() => ({ granted: new Set<string>() }))
const shown = vi.hoisted(() => ({ libraries: [] as Array<{ id: number }> }))
const measured = vi.hoisted(() => ({ width: 0, height: 0 }))
const live = vi.hoisted(() => ({ progress: {} as Record<number, { progressPercent: number }> }))

vi.mock('@/features/dashboard/api/dashboard-widget.api', () => api)
vi.mock('@/features/dashboard/composables/useDashboardWidgets', () => ({
  useDashboardWidgets: () => ({ readingGoal: ref(12), saveReadingGoal }),
}))
vi.mock('@vueuse/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@vueuse/core')>()),
  useElementSize: () => ({ width: ref(measured.width), height: ref(measured.height) }),
}))
vi.mock('@/features/auth/composables/usePermissions', () => ({
  usePermissions: () => ({ hasPermission: (name: string) => permissions.granted.has(name) }),
}))
vi.mock('@/features/library/composables/useLibraries', () => ({ useLibraries: () => ({ libraries: ref(shown.libraries) }) }))
vi.mock('@/features/book-requests/composables/useBookRequestProgress', () => ({
  useBookRequestProgress: () => ({ progressByRequest: ref(live.progress) }),
}))

const stubs = {
  BookCoverSurface: { template: '<div><slot /></div>' },
  BookCoverArtwork: { template: '<div data-testid="cover" />' },
  AuthorPortrait: { props: ['author'], template: '<img :alt="author.name" />' },
  RequestCover: { template: '<div data-testid="request-cover" />' },
  RouterLink: RouterLinkStub,
}

const HOUR = 3600

function book(bookId: number, title = `Book ${bookId}`): WidgetBook {
  return { bookId, title, authors: ['Ann Leckie'], hasCover: true, fileId: bookId * 10, fileFormat: 'epub' }
}

function opened(bookId: number, progress: number, title?: string): WidgetBookInProgress {
  return { ...book(bookId, title), progress }
}

async function show(component: Component, props: Record<string, unknown> = {}) {
  const wrapper = mount(component, { props, global: { stubs } })
  await flushPromises()
  return wrapper
}

type Shown = Awaited<ReturnType<typeof show>>

const reader = (bookId: number) => ({ name: 'reader', params: { bookId, fileId: bookId * 10 }, query: { format: 'epub' } })
const links = (wrapper: Shown) => wrapper.findAllComponents(RouterLinkStub).map((link) => link.props('to'))
const button = (wrapper: Shown, text: string) => wrapper.findAll('button').find((entry) => entry.text() === text)!

beforeEach(() => {
  i18n.global.locale.value = 'en'
  localStorage.clear()
  Object.assign(measured, { width: 0, height: 0 })
  vi.clearAllMocks()
  live.progress = {}
})

afterEach(() => {
  vi.useRealTimers()
})

describe('every card', () => {
  it('offers to try again when its own data could not be loaded', async () => {
    vi.useFakeTimers()
    api.fetchYourWeek.mockRejectedValue(new Error('offline'))
    const wrapper = await show(YourWeekWidget)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(wrapper.get('[role="alert"]').text()).toContain('Failed to load')

    api.fetchYourWeek.mockResolvedValue({ days: [], totalSeconds: HOUR, previousSeconds: 0 })
    await wrapper.get('[role="alert"] button').trigger('click')
    await flushPromises()

    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('1h')
  })

  it('is named by its heading and says when it is loading', async () => {
    api.fetchPickForMe.mockReturnValue(new Promise(() => {}))
    const wrapper = await show(PickForMeWidget)
    const card = wrapper.get('section')

    expect(card.attributes('aria-busy')).toBe('true')
    expect(wrapper.get(`[id="${card.attributes('aria-labelledby')}"]`).text()).toBe('Pick for Me')
    expect(wrapper.get('[role="status"]').text()).toContain('Loading')
  })
})

describe('ReadingGoalWidget', () => {
  const goal = {
    goalBooks: 12,
    completedBooks: 5,
    year: new Date().getFullYear(),
    projectedBooks: 14,
    finishedBooks: [book(1), book(2), book(3), book(4), book(5)],
  }

  it('fills the wall with finished books and leaves a place for each one to go', async () => {
    api.fetchReadingGoal.mockResolvedValue(goal)
    const wrapper = await show(ReadingGoalWidget)

    expect(wrapper.text()).toContain('7 more to reach 12')
    expect(wrapper.text()).toContain('14 by New Year')
    expect(wrapper.findAll('[data-testid="cover"]')).toHaveLength(5)
    expect(wrapper.findAll('.border-dashed')).toHaveLength(7)
  })

  it('says a goal is met, and projects nothing that has already happened', async () => {
    api.fetchReadingGoal.mockResolvedValue({ ...goal, completedBooks: 14 })
    const wrapper = await show(ReadingGoalWidget)

    expect(wrapper.text()).toContain('Goal of 12 met')
    expect(wrapper.text()).not.toContain('by New Year')
  })

  it('saves a goal typed in the card and shows the new one', async () => {
    api.fetchReadingGoal.mockResolvedValueOnce({ ...goal, goalBooks: null }).mockResolvedValueOnce({ ...goal, goalBooks: 20 })
    saveReadingGoal.mockResolvedValue(undefined)
    const wrapper = await show(ReadingGoalWidget)

    await button(wrapper, 'Set goal').trigger('click')
    await wrapper.get('input').setValue('20')
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(saveReadingGoal).toHaveBeenCalledWith(20)
    expect(wrapper.find('form').exists()).toBe(false)
    expect(wrapper.text()).toContain('15 more to reach 20')
  })

  it.each(['0', '1000', ''])('does not save %j as a goal', async (value) => {
    api.fetchReadingGoal.mockResolvedValue({ ...goal, goalBooks: null })
    const wrapper = await show(ReadingGoalWidget)
    await button(wrapper, 'Set goal').trigger('click')
    await wrapper.get('input').setValue(value)
    await wrapper.get('form').trigger('submit')

    expect(saveReadingGoal).not.toHaveBeenCalled()
  })
})

describe('GetStartedWidget', () => {
  const steps = [
    { id: 'open-book', done: true },
    { id: 'set-goal', done: false },
    { id: 'connect-device', done: false },
    { id: 'use-app', done: false },
  ]

  it('ticks off what is done and leads to what is not', async () => {
    permissions.granted = new Set(['koreader_sync'])
    const wrapper = await show(GetStartedWidget, { steps })

    expect(wrapper.text()).toContain('1 of 4')
    expect(wrapper.findAll('li')[0]!.text()).toContain('Open your first book')
    expect(wrapper.findAll('li')[0]!.text()).toContain('Done')
    expect(wrapper.findAll('li')[0]!.find('a, button').exists()).toBe(false)
    expect(links(wrapper)).toEqual([{ name: 'settings-koreader' }])
    expect(button(wrapper, 'Get the mobile app').attributes('aria-haspopup')).toBe('menu')
  })

  it('lets readers choose either store from the keyboard', async () => {
    const wrapper = await show(GetStartedWidget, { steps })
    try {
      await button(wrapper, 'Get the mobile app').trigger('keydown', { key: 'Enter' })
      await flushPromises()

      expect(Array.from(document.body.querySelectorAll('[role="menuitem"]'), (item) => item.getAttribute('href'))).toEqual([
        'https://apps.apple.com/app/id6811807346',
        'https://play.google.com/store/apps/details?id=app.bookorbit.reader',
      ])
    } finally {
      wrapper.unmount()
    }
  })

  it('leads to the only library, or to all of them', async () => {
    const first = [{ id: 'open-book', done: false }]
    shown.libraries = [{ id: 4 }]
    expect(links(await show(GetStartedWidget, { steps: first }))).toEqual([{ name: 'library', params: { id: 4 } }])
    shown.libraries = [{ id: 4 }, { id: 5 }]
    expect(links(await show(GetStartedWidget, { steps: first }))).toEqual([{ name: 'libraries' }])
  })

  it('opens the editor of the goal card', async () => {
    api.fetchReadingGoal.mockResolvedValue({ year: 2026, goalBooks: null, completedBooks: 0, projectedBooks: 0, finishedBooks: [] })
    HTMLElement.prototype.scrollIntoView = vi.fn<() => void>()
    const goal = await show(ReadingGoalWidget)
    const before = useGoalEditor().requests.value

    await button(await show(GetStartedWidget, { steps }), 'Set a reading goal').trigger('click')
    await flushPromises()

    expect(useGoalEditor().requests.value).toBe(before + 1)
    expect(goal.find('input').exists()).toBe(true)
  })

  it('can be closed', async () => {
    const wrapper = await show(GetStartedWidget, { steps })

    await wrapper.get('[aria-label="Close Get Started"]').trigger('click')

    expect(wrapper.emitted('close')).toHaveLength(1)
  })
})

describe('ReadingStreakWidget', () => {
  const streak = { currentStreak: 8, longestStreak: 120, startDate: '2026-12-13', dailyMinutes: [20, 0] }

  it.each([
    [8, false, 'Read today to make it 9'],
    [0, false, 'Read today to start one'],
    [8, true, 'Today is counted'],
  ])('with %i days and today read %s says "%s"', async (currentStreak, today, prompt) => {
    api.fetchReadingStreak.mockResolvedValue({ ...streak, currentStreak, lastSevenDays: [true, true, true, true, true, true, today] })

    expect((await show(ReadingStreakWidget)).text()).toContain(prompt)
  })

  it('draws more weeks in a wide card and tells each day apart', async () => {
    api.fetchReadingStreak.mockResolvedValue({ ...streak, lastSevenDays: [] })
    const narrow = await show(ReadingStreakWidget)
    measured.width = 535
    const wide = await show(ReadingStreakWidget)
    const days = (wrapper: Shown) => wrapper.findAll('[role="img"] [title]')

    expect(Math.ceil(days(narrow).length / 7)).toBe(21)
    expect(Math.ceil(days(wide).length / 7)).toBe(34)
    expect(days(narrow).at(-2)!.attributes('title')).toContain('20m')
  })
})

describe('MonthlyChallengeWidget', () => {
  const challenge = {
    challengeType: 'short-read',
    title: '',
    description: 'Finish a book under 200 pages',
    progress: 0,
    target: 1,
    completed: false,
    month: 12,
    year: 2026,
  }

  it('offers books that would win the month, with the time each takes', async () => {
    api.fetchMonthlyChallenge.mockResolvedValue({ ...challenge, books: [1, 2, 3, 4].map((id) => ({ ...opened(id, 0), secondsLeft: id * HOUR })) })
    const wrapper = await show(MonthlyChallengeWidget)

    expect(wrapper.get('h2').text()).toContain('December Challenge')
    expect(wrapper.text()).toContain('Under 200 pages')
    expect(links(wrapper)).toHaveLength(3)
    expect(wrapper.text()).toContain('3h')
    expect(wrapper.text()).not.toContain('0 of 1')
  })

  it('always says how far along a month is that is won a step at a time', async () => {
    api.fetchMonthlyChallenge.mockResolvedValue({
      ...challenge,
      challengeType: 'page-milestone',
      progress: 120,
      target: 500,
      books: [1, 2, 3, 4].map((id) => ({ ...opened(id, 0), secondsLeft: null })),
    })
    const wrapper = await show(MonthlyChallengeWidget)

    expect(links(wrapper)).toHaveLength(2)
    expect(wrapper.text()).toContain('120 of 500')
  })

  it('fills the room fewer books leave with how far along the month is', async () => {
    api.fetchMonthlyChallenge.mockResolvedValue({ ...challenge, completed: true, progress: 1, books: [{ ...opened(1, 0), secondsLeft: null }] })
    const wrapper = await show(MonthlyChallengeWidget)

    expect(wrapper.text()).toContain('Finish a book under 200 pages')
    expect(wrapper.text()).toContain('1 of 1')
    expect(wrapper.text()).toContain('Done')
  })
})

describe('TimeToReadWidget', () => {
  it('says what the chosen sitting does, and remembers the choice', async () => {
    api.fetchTimeToRead.mockResolvedValue({
      books: [
        { ...opened(1, 40), secondsLeft: 2 * HOUR },
        { ...opened(2, 0), secondsLeft: 20 * 60 },
      ],
    })
    const wrapper = await show(TimeToReadWidget)

    expect(button(wrapper, '30m').attributes('aria-pressed')).toBe('true')
    expect(wrapper.text()).toContain('Finish it')
    expect(wrapper.text()).toContain('+15%')
    expect(links(wrapper)).toEqual([reader(2), reader(1)])

    await button(wrapper, '2h').trigger('click')
    expect(wrapper.text()).not.toContain('+')

    const again = await show(TimeToReadWidget)
    expect(button(again, '2h').attributes('aria-pressed')).toBe('true')
  })
})

describe('PickForMeWidget', () => {
  const pick = (bookId: number, overrides: Partial<PickForMeBook>): PickForMeBook => ({
    ...book(bookId),
    reason: 'longest-wait',
    waitingDays: 121,
    rating: null,
    pageCount: 331,
    secondsTotal: 3 * HOUR,
    seriesIndex: null,
    ...overrides,
  })

  it('gives a reason for each book and moves on when asked again', async () => {
    api.fetchPickForMe.mockResolvedValue({ books: [pick(1, {}), pick(2, { reason: 'next-in-series', seriesName: 'Imperial Radch' })] })
    const wrapper = await show(PickForMeWidget)

    expect(wrapper.text()).toContain('121 days on your shelf')
    expect(wrapper.text()).toContain('331 pages, about 3h')
    expect(links(wrapper)).toContainEqual(reader(1))

    await button(wrapper, 'Again').trigger('click')
    expect(wrapper.text()).toContain('Imperial Radch')
    expect(wrapper.text()).toContain('2 of 2')

    await button(wrapper, 'Again').trigger('click')
    expect(wrapper.get('h3').text()).toBe('Book 1')
  })
})

describe('YourWeekWidget', () => {
  const days = [
    { date: '2026-12-13', seconds: 0, books: [] },
    { date: '2026-12-14', seconds: 40 * 60, books: [book(1, 'Emma'), book(2, 'Dune')] },
  ]

  it.each([
    [2 * HOUR, HOUR, '2h, 1h more than last'],
    [HOUR, 2 * HOUR, '1h, 1h less than last'],
  ])('sets %i seconds against %i from the week before', async (totalSeconds, previousSeconds, text) => {
    api.fetchYourWeek.mockResolvedValue({ days, totalSeconds, previousSeconds })

    expect((await show(YourWeekWidget)).get('header').text()).toContain(text)
  })

  it('compares nothing with a week that had no reading', async () => {
    api.fetchYourWeek.mockResolvedValue({ days, totalSeconds: HOUR, previousSeconds: 0 })

    expect((await show(YourWeekWidget)).get('header').text()).not.toContain('last')
  })

  it('reads each day out with its time and titles', async () => {
    api.fetchYourWeek.mockResolvedValue({ days, totalSeconds: HOUR, previousSeconds: 0 })
    const labels = (await show(YourWeekWidget)).findAll('li a').map((link) => link.attributes('aria-label'))

    expect(labels[0]).toContain('Sunday')
    expect(labels[1]).toMatch(/Today.*40m.*Emma.*Dune/)
  })
})

describe('YourSeriesWidget', () => {
  const entry = (overrides: Partial<YourSeriesEntry> = {}): YourSeriesEntry => ({
    seriesId: 5,
    name: 'Imperial Radch',
    unit: null,
    slots: [
      { seriesIndex: '1', book: opened(1, 100) },
      { seriesIndex: '2', book: opened(2, 30) },
      { seriesIndex: '3', book: null },
    ],
    currentBookId: 2,
    currentStarted: true,
    finishedCount: 1,
    ownedCount: 2,
    missingCount: 1,
    ...overrides,
  })

  it('marks the book being read and keeps a place for the missing one', async () => {
    api.fetchYourSeries.mockResolvedValue({ series: [entry(), entry({ seriesId: 6, name: 'Saga' })] })
    const wrapper = await show(YourSeriesWidget)

    expect(wrapper.text()).toContain('Reading book 2')
    expect(wrapper.text()).toContain('1 missing')
    expect(wrapper.findAll('[aria-current="true"]')).toHaveLength(1)
    expect(wrapper.findAll('.border-dashed').map((place) => place.text())).toEqual(['3'])
  })

  it('shows one series at a time, round and round', async () => {
    api.fetchYourSeries.mockResolvedValue({ series: [entry(), entry({ seriesId: 6, name: 'Saga' })] })
    const wrapper = await show(YourSeriesWidget)
    const name = () => wrapper.get('h3').text()
    expect(wrapper.get('header').text()).toContain('1 of 2')

    await wrapper.get('button[aria-label="Next"]').trigger('click')
    expect(name()).toBe('Saga')
    expect(wrapper.get('header').text()).toContain('2 of 2')
    await wrapper.get('button[aria-label="Next"]').trigger('click')
    expect(name()).toBe('Imperial Radch')
  })

  it('opens the book it stands at, or the series when there is none left to read', async () => {
    api.fetchYourSeries.mockResolvedValue({ series: [entry()] })
    expect(links(await show(YourSeriesWidget))).toContainEqual(reader(2))

    api.fetchYourSeries.mockResolvedValue({ series: [entry({ currentBookId: null, currentStarted: false, missingCount: 0 })] })
    const finished = await show(YourSeriesWidget)
    expect(finished.text()).toContain('Open series')
    expect(finished.find('button[aria-label="Next"]').exists()).toBe(false)
  })

  it('keeps the book it stands at in view in a long series', async () => {
    const slots = Array.from({ length: 16 }, (_, place) => ({ seriesIndex: String(place + 1), book: opened(place + 1, 0) }))
    api.fetchYourSeries.mockResolvedValue({ series: [entry({ slots, currentBookId: 9 })] })
    const wrapper = await show(YourSeriesWidget)

    const shown = wrapper.findAll('li a').map((link) => link.attributes('aria-label'))
    expect(shown.length).toBeLessThan(16)
    expect(shown.slice(0, 2)).toEqual(['Book 8', 'Book 9'])
  })

  it.each([
    [{ currentStarted: false }, 'Book 2 is next'],
    [{ currentStarted: false, missingCount: 4, unit: 'issue' as const }, 'Issue 2 is next'],
    [{ missingCount: 0 }, '1 of 2 read'],
    [{ currentBookId: null, currentStarted: false, missingCount: 0, finishedCount: 2 }, 'All 2 read'],
  ])('with %j says "%s"', async (overrides, note) => {
    api.fetchYourSeries.mockResolvedValue({ series: [entry(overrides)] })

    expect((await show(YourSeriesWidget)).text()).toContain(note)
  })

  it('names a decimal position as it is written', async () => {
    const slots = [
      { seriesIndex: '5', book: opened(1, 100) },
      { seriesIndex: '5.10', book: opened(2, 0) },
    ]
    api.fetchYourSeries.mockResolvedValue({ series: [entry({ slots, currentStarted: false, missingCount: 0 })] })

    expect((await show(YourSeriesWidget)).text()).toContain('Book 5.10 is next')
  })

  it('draws the book a series stands at large', async () => {
    api.fetchYourSeries.mockResolvedValue({ series: [entry()] })
    const wrapper = await show(YourSeriesWidget)

    expect(links(wrapper)[0]).toEqual({ name: 'book-detail', params: { bookId: 2 } })
    expect(wrapper.get('h3').text()).toBe('Imperial Radch')
  })
})

describe('YourAuthorsWidget', () => {
  const author = (authorId: number, unreadCount: number): YourAuthor => ({
    authorId,
    name: `Author ${authorId}`,
    imageUrl: null,
    bookCount: 6,
    unreadCount,
    books: [1, 2, 3, 4, 5, 6].map((place) => ({ ...opened(authorId * 10 + place, 50), unread: place <= unreadCount })),
  })

  it('shows the books of the author picked, unread ones tagged', async () => {
    api.fetchYourAuthors.mockResolvedValue({ authors: [author(1, 2), author(2, 0)] })
    const wrapper = await show(YourAuthorsWidget)

    expect(wrapper.text()).toContain('2 unread of 6')
    expect(wrapper.findAll('li')).toHaveLength(5)
    expect(wrapper.findAll('li').filter((item) => item.text() === 'Unread')).toHaveLength(2)

    await wrapper.get('button[aria-label="Author 2"]').trigger('click')
    expect(wrapper.text()).toContain('All 6 opened')
    expect(links(wrapper)).toContainEqual({ name: 'author-detail', params: { id: 2 } })
  })

  it('offers nobody to pick when there is one author', async () => {
    api.fetchYourAuthors.mockResolvedValue({ authors: [author(1, 2)] })
    const wrapper = await show(YourAuthorsWidget)

    expect(wrapper.find('[role="group"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('Author 1')
  })
})

describe('WhereWereWeWidget', () => {
  const recap = (overrides: Partial<WhereWereWeWidgetData>): WhereWereWeWidgetData => ({
    status: 'ready',
    book: { ...opened(1, 71), secondsLeft: 2 * HOUR },
    lastReadAt: null,
    beats: [
      { chapterTitle: 'One', chapterNumber: 11, text: 'The ship wakes.' },
      { chapterTitle: 'Two', chapterNumber: 12, text: 'Breq lands.' },
    ],
    ...overrides,
  })

  it('tells the last turns with their chapters', async () => {
    api.fetchWhereWereWe.mockResolvedValue(recap({}))
    const wrapper = await show(WhereWereWeWidget)

    expect(wrapper.findAll('li').map((beat) => beat.text())).toEqual(['Ch 11The ship wakes.', 'Ch 12Breq lands.'])
    expect(wrapper.text()).toContain('71%, 2h left')
  })

  it('leaves the chapter column out when a chapter has only a name', async () => {
    api.fetchWhereWereWe.mockResolvedValue(recap({ beats: [{ chapterTitle: 'Prologue', chapterNumber: null, text: 'The ship wakes.' }] }))

    expect((await show(WhereWereWeWidget)).get('li').text()).toBe('The ship wakes.')
  })

  it('asks again while the recap is being written, and stops once it is there', async () => {
    vi.useFakeTimers()
    api.fetchWhereWereWe.mockResolvedValueOnce(recap({ status: 'writing', beats: [] })).mockResolvedValue(recap({}))
    const wrapper = await show(WhereWereWeWidget)
    expect(wrapper.findAll('li')).toHaveLength(0)
    expect(links(wrapper)).toContainEqual(reader(1))

    await vi.advanceTimersByTimeAsync(3_000)
    expect(wrapper.findAll('li')).toHaveLength(2)

    await vi.advanceTimersByTimeAsync(60_000)
    expect(api.fetchWhereWereWe).toHaveBeenCalledTimes(2)
  })

  it('stops asking when the page is left', async () => {
    vi.useFakeTimers()
    api.fetchWhereWereWe.mockResolvedValue(recap({ status: 'writing', beats: [] }))
    const wrapper = await show(WhereWereWeWidget)
    wrapper.unmount()

    await vi.advanceTimersByTimeAsync(60_000)
    expect(api.fetchWhereWereWe).toHaveBeenCalledTimes(1)
  })
})

describe('OnItsWayWidget', () => {
  const request = (requestId: number, overrides: Partial<IncomingBook>): IncomingBook => ({
    requestId,
    title: `Request ${requestId}`,
    authors: [],
    mediaKind: 'ebook',
    coverUrl: null,
    status: 'approved',
    downloadProgress: null,
    book: null,
    ...overrides,
  })

  it('leads to the reader once a book is here and to its request until then', async () => {
    live.progress = { 2: { progressPercent: 64 } }
    const wrapper = await show(OnItsWayWidget, {
      data: {
        total: 4,
        books: [request(1, { status: 'available', book: book(1) }), request(2, { status: 'downloading', downloadProgress: 20 }), request(3, {})],
      },
    })

    expect(wrapper.get('header').text()).toContain('4 requests')
    expect(links(wrapper)).toEqual([
      { name: 'book-requests' },
      reader(1),
      { name: 'book-request-detail', params: { id: 2 } },
      { name: 'book-request-detail', params: { id: 3 } },
    ])
    const rows = wrapper.findAll('li').map((row) => row.text())
    expect(rows[0]).toContain('Read')
    expect(rows[1]).toContain('64%')
    expect(rows[2]).toContain('Looking')
  })
})
