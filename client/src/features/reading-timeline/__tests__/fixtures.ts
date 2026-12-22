import { mount, RouterLinkStub, type DOMWrapper, type VueWrapper } from '@vue/test-utils'
import { computed, defineComponent, h, reactive, ref, type Component } from 'vue'
import type {
  ReadingTimelineBook,
  ReadingTimelineCalendar,
  ReadingTimelineDay,
  ReadingTimelineMilestone,
  ReadingTimelineMonth,
  ReadingTimelineSession,
  ReadingTimelineSitting,
} from '@bookorbit/types'
import type { SessionEdit } from '../composables/useSessionEditing'
import { provideTimeline } from '../lib/timeline-context'

export function month(key: string, overrides: Partial<ReadingTimelineMonth> = {}): ReadingTimelineMonth {
  return {
    month: key,
    seconds: 0,
    readingSeconds: 0,
    listeningSeconds: 0,
    daysRead: 0,
    books: 0,
    finished: 0,
    highlights: 0,
    devices: [],
    longestDay: null,
    ...overrides,
  }
}

/** The calendar of an account that did something on `days`, given oldest first. */
export function calendarOf(days: string[], today: string): ReadingTimelineCalendar {
  return {
    timezone: 'UTC',
    timezoneSet: true,
    today,
    days: days.map((day) => ({ day, seconds: 600, listeningSeconds: 0, lines: 1 })),
    months: [...new Set(days.map((day) => day.slice(0, 7)))].map((key) => month(key)),
  }
}

export function book(id: number, title: string | null, overrides: Partial<ReadingTimelineBook> = {}): ReadingTimelineBook {
  return { id, title, authors: [], hasCover: false, coverVersion: null, libraryId: 1, libraryName: 'Novels', pageCount: null, ...overrides }
}

export function session(overrides: Partial<ReadingTimelineSession> = {}): ReadingTimelineSession {
  return {
    id: 1,
    startedAt: '2026-12-20T07:42:00.000Z',
    endedAt: '2026-12-20T08:30:00.000Z',
    durationSeconds: 2880,
    secondsOnDay: 2880,
    progressFrom: 41,
    progressTo: 48,
    endProgress: 48,
    device: 'kobo',
    sessionType: 'read',
    format: 'epub',
    ...overrides,
  }
}

/** Forty-eight minutes of book 10 on a Kobo, 7:42 to 8:30 in UTC. */
export function sitting(overrides: Partial<ReadingTimelineSitting> = {}): ReadingTimelineSitting {
  return {
    key: '1',
    bookId: 10,
    medium: 'reading',
    startedAt: '2026-12-20T07:42:00.000Z',
    endedAt: '2026-12-20T08:30:00.000Z',
    crossesMidnight: false,
    seconds: 2880,
    progressFrom: 41,
    progressTo: 48,
    devices: ['kobo'],
    formats: ['epub'],
    sessions: [session()],
    milestones: [],
    highlightCount: 0,
    highlights: [],
    titleDay: null,
    ...overrides,
  }
}

/** A finished read; pass `kind` and the rest for any other. */
export function milestone(overrides: Partial<ReadingTimelineMilestone> = {}): ReadingTimelineMilestone {
  return {
    attemptId: 1,
    kind: 'completed',
    bookId: 10,
    title: null,
    startedOn: null,
    endedOn: null,
    days: null,
    rating: null,
    earlierReads: 0,
    ...overrides,
  }
}

export function dayOf(day: string, overrides: Partial<ReadingTimelineDay> = {}): ReadingTimelineDay {
  return {
    day,
    seconds: 0,
    readingSeconds: 0,
    listeningSeconds: 0,
    removedSeconds: 0,
    sittings: [],
    more: null,
    brief: null,
    milestones: [],
    achievements: [],
    highlights: [],
    journal: [],
    ...overrides,
  }
}

/** What a screen reader says for a control: its label, or its text without the hidden parts. */
export function nameOf(element: Element): string {
  const label = element.getAttribute('aria-label')
  if (label) return label
  const copy = element.cloneNode(true) as Element
  for (const hidden of copy.querySelectorAll('[aria-hidden="true"]')) hidden.remove()
  return (copy.textContent ?? '').replace(/\s+/g, ' ').trim()
}

export function findButton(wrapper: VueWrapper, name: string | RegExp): DOMWrapper<HTMLButtonElement> | undefined {
  return wrapper.findAll('button').find((candidate) => {
    const spoken = nameOf(candidate.element)
    return typeof name === 'string' ? spoken === name : name.test(spoken)
  })
}

export function button(wrapper: VueWrapper, name: string | RegExp): DOMWrapper<HTMLButtonElement> {
  const found = findButton(wrapper, name)
  if (!found) throw new Error(`No button named ${name}. There are: ${wrapper.findAll('button').map((candidate) => nameOf(candidate.element))}`)
  return found
}

/** The page's text as one line, so wording can be compared whatever the markup around it. */
export function textOf(wrapper: { element: Element }): string {
  return (wrapper.element.textContent ?? '').replace(/\s+/g, ' ').trim()
}

interface TimelineMountOptions {
  props: Record<string, unknown>
  books?: ReadingTimelineBook[]
  today?: string
  timezone?: string
  oneBook?: boolean
  /** Lines already open, by the key the line toggles. */
  open?: string[]
}

/** Mounts a line of the list the way the page does: with the page's books, clock and open lines around it. */
export function mountInTimeline(component: Component, options: TimelineMountOptions) {
  const props = reactive({ ...options.props })
  const openKeys = ref(new Set(options.open))
  const books = new Map((options.books ?? [book(10, 'Dune', { authors: ['Frank Herbert'] })]).map((entry) => [entry.id, entry]))
  const shownOnly: number[] = []
  const edits: SessionEdit[] = []
  const Page = defineComponent({
    setup() {
      provideTimeline({
        timezone: computed(() => options.timezone ?? 'UTC'),
        today: computed(() => options.today ?? '2026-12-21'),
        oneBook: computed(() => options.oneBook ?? false),
        filtered: computed(() => options.oneBook ?? false),
        bookOf: (id) => (id === null ? null : (books.get(id) ?? null)),
        isOpen: (key) => openKeys.value.has(key),
        toggle: (key) => {
          if (!openKeys.value.delete(key)) openKeys.value.add(key)
        },
        showOnlyBook: (id) => shownOnly.push(id),
        edit: (change) => edits.push(change),
      })
      return () => h('ul', [h(component, props)])
    },
  })
  const wrapper = mount(Page, { global: { stubs: { RouterLink: RouterLinkStub } } })
  return { wrapper, props, line: wrapper.findComponent(component), shownOnly, edits }
}
