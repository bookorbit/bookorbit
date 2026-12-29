import { beforeEach, describe, expect, it } from 'vitest'
import type { ReadingTimelineMilestone } from '@bookorbit/types'
import { activateI18nLocale } from '@/i18n'
import TimelineMilestoneLines from '../components/TimelineMilestoneLines.vue'
import { book, button, milestone, mountInTimeline, textOf } from './fixtures'

const BOOKS = [book(10, 'Dune'), book(11, 'Emma'), book(12, 'Ulysses'), book(13, 'Middlemarch'), book(14, null)]

function mountLines(milestones: ReadingTimelineMilestone[]) {
  const page = mountInTimeline(TimelineMilestoneLines, { props: { milestones, day: '2026-12-20' }, books: BOOKS })
  return { ...page, lines: () => page.wrapper.findAll('ul > li').map(textOf) }
}

/** One milestone per book, from book 10 on. */
function several(count: number, overrides: Partial<ReadingTimelineMilestone> = {}) {
  return Array.from({ length: count }, (_, index) => milestone({ attemptId: index + 1, bookId: 10 + index, ...overrides }))
}

describe('TimelineMilestoneLines', () => {
  beforeEach(() => activateI18nLocale('en'))

  it('says what became of each book, with its stars and how long the read took', () => {
    const { lines } = mountLines([
      milestone({ attemptId: 1, days: 12, rating: 4.5 }),
      milestone({ attemptId: 2, kind: 'skimmed', bookId: 11, days: 1 }),
      milestone({ attemptId: 3, kind: 'abandoned', bookId: 12 }),
      milestone({ attemptId: 4, kind: 'started', bookId: 13 }),
    ])
    const [finished, skimmed, abandoned, started] = lines()
    expect(finished).toMatch(/^Finished Dune ?4\.5 ?stars ?in 12 days$/)
    expect(skimmed).toMatch(/^Skimmed Emma ?in one day$/)
    expect(abandoned).toBe('Abandoned Ulysses')
    expect(started).toBe('Started Middlemarch')
  })

  it('puts endings before starts, whatever order they come in', () => {
    const { lines } = mountLines([milestone({ attemptId: 1, kind: 'started', bookId: 11 }), milestone({ attemptId: 2 })])
    expect(lines()).toEqual(['Finished Dune', 'Started Emma'])
  })

  it('says when a book was started again', () => {
    expect(mountLines([milestone({ kind: 'started', earlierReads: 2 })]).lines()).toEqual(['Started Dune again'])
  })

  it('names a removed book by the title saved with its read', () => {
    expect(mountLines([milestone({ bookId: null, title: 'The Lost Book' })]).lines()).toEqual(['Finished The Lost Book'])
  })

  it('calls a book untitled when neither it nor its read has a title', () => {
    expect(mountLines([milestone({ bookId: 14 })]).lines()).toEqual(['Finished Untitled'])
  })

  it('gives three books of one kind a line each', () => {
    expect(mountLines(several(3)).lines()).toEqual(['Finished Dune', 'Finished Emma', 'Finished Ulysses'])
  })

  it('folds more than three of one kind into a line that opens and closes', async () => {
    const { wrapper, lines } = mountLines([
      ...several(3),
      milestone({ attemptId: 4, bookId: null, title: 'The Lost Book', rating: 3, days: 2 }),
      milestone({ attemptId: 9, kind: 'started', bookId: 13 }),
    ])
    const fold = () => button(wrapper, 'Finished 4 books')
    expect(fold().attributes('aria-expanded')).toBe('false')
    expect(lines()).toHaveLength(2)
    expect(lines()[1]).toBe('Started Middlemarch')
    expect(textOf(wrapper)).not.toContain('Emma')

    await fold().trigger('click')
    expect(fold().attributes('aria-expanded')).toBe('true')
    const opened = textOf(wrapper)
    for (const title of ['Dune', 'Emma', 'Ulysses', 'The Lost Book']) expect(opened).toContain(title)
    expect(opened).toMatch(/The Lost Book ?3 ?stars ?in 2 days/)

    await fold().trigger('click')
    expect(textOf(wrapper)).not.toContain('Emma')
  })

  it('folds each kind on its own', () => {
    const starts = several(4, { kind: 'started' }).map((entry) => ({ ...entry, attemptId: entry.attemptId + 20 }))
    const { wrapper } = mountLines([...several(4), ...starts])
    expect(button(wrapper, 'Finished 4 books').attributes('aria-expanded')).toBe('false')
    expect(button(wrapper, 'Started 4 books').attributes('aria-expanded')).toBe('false')
  })
})
