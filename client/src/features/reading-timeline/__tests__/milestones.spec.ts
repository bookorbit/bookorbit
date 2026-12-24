import { beforeEach, describe, expect, it } from 'vitest'
import { READING_ATTEMPT_OUTCOMES, type ReadingTimelineMilestoneKind } from '@bookorbit/types'
import { activateI18nLocale, i18n } from '@/i18n'
import { MILESTONE_ICONS, milestoneVerbKey } from '../lib/milestones'

const KINDS: ReadingTimelineMilestoneKind[] = ['started', ...READING_ATTEMPT_OUTCOMES]

function word(kind: ReadingTimelineMilestoneKind, earlierReads: number) {
  return i18n.global.t(`readingTimeline.milestone.${milestoneVerbKey({ kind, earlierReads })}`)
}

describe('milestones', () => {
  beforeEach(() => activateI18nLocale('en'))

  it('names every kind of milestone', () => {
    expect(KINDS.map((kind) => word(kind, 0)).sort()).toEqual(['Abandoned', 'Finished', 'Skimmed', 'Started'])
  })

  it('calls the start of a reread a new start, and its ending by the ending', () => {
    expect(word('started', 1)).toBe('Started again')
    expect(word('started', 3)).toBe('Started again')
    expect(word('completed', 1)).toBe('Finished')
    expect(word('abandoned', 2)).toBe('Abandoned')
  })

  it('gives every kind its own icon', () => {
    const icons = KINDS.map((kind) => MILESTONE_ICONS[kind])
    expect(icons.every(Boolean)).toBe(true)
    expect(new Set(icons).size).toBe(KINDS.length)
  })
})
