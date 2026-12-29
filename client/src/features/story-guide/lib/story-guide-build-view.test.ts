import { describe, expect, it } from 'vitest'
import type { StoryGuideStatus } from '@bookorbit/types'

import { storyGuideBuildView } from './story-guide-build-view'
import { storyGuidePresentation } from './story-guide-presentation'

function status(overrides: Partial<StoryGuideStatus> = {}): StoryGuideStatus {
  return {
    fileId: 812,
    textKey: 'a'.repeat(64),
    canManage: true,
    build: { allowed: true },
    guide: null,
    job: null,
    estimate: { words: 98_000, minutes: 6, cost: 0.1 },
    ...overrides,
  }
}

const GUIDE = { builtAt: '2026-11-09T18:20:00.000Z', coverage: 1, format: 1, outdated: false, modelsChanged: false }

function view(value: StoryGuideStatus | null, answered = true, managesSettings = true) {
  return storyGuideBuildView({ answered, status: value, presentation: storyGuidePresentation({ status: value, managesSettings }) })
}

describe('storyGuideBuildView', () => {
  it('waits for the first answer', () => {
    expect(view(null, false)).toEqual({ kind: 'loading' })
    expect(view(status(), false)).toEqual({ kind: 'loading' })
  })

  it('keeps waiting while the server is still reading the book', () => {
    expect(view(status({ textKey: null, build: { allowed: false, reason: 'checking' }, estimate: undefined }))).toEqual({ kind: 'loading' })
  })

  it('asks to build with the estimate the book page would show', () => {
    expect(view(status())).toEqual({ kind: 'confirm', estimate: 'About 6 minutes and $0.10.' })
    expect(view(status({ estimate: undefined }))).toEqual({ kind: 'confirm', estimate: null })
  })

  it('says why a book cannot be built, pointing admins at the AI settings when that is where it is fixed', () => {
    const tooLong = status({ build: { allowed: false, reason: 'too-long', limit: 400_000 }, estimate: undefined })
    const refused = view(tooLong)
    expect(refused.kind).toBe('refused')
    if (refused.kind !== 'refused') return
    expect(refused.sentence.length).toBeGreaterThan(0)
    expect(refused.settingsHint).toBe(true)

    const readerView = view(tooLong, true, false)
    expect(readerView.kind === 'refused' && readerView.settingsHint).toBe(false)
  })

  it('points at the book page when a build is already under way', () => {
    expect(view(status({ job: { kind: 'build', state: 'queued', position: 1 } }))).toEqual({
      kind: 'building',
      line: 'Story guide waiting to start',
    })
    const startsAt = new Date(Date.now() + 3_600_000).toISOString()
    expect(view(status({ job: { kind: 'build', state: 'queued', position: 1, startsAt } }))).toMatchObject({
      kind: 'building',
      line: expect.stringContaining('This one waits until'),
    })
    const running = view(status({ job: { kind: 'build', state: 'running', phase: 'lines', done: 3, total: 30 } }))
    expect(running.kind).toBe('building')

    const paused = view(status({ job: { kind: 'build', state: 'paused', reason: 'budget' } }))
    expect(paused.kind).toBe('building')
  })

  it('says a guide already exists, and whether a better one is waiting', () => {
    const built = view(status({ guide: GUIDE }))
    expect(built.kind).toBe('built')
    if (built.kind !== 'built') return
    expect(built.improved).toBe(false)
    expect(built.line).toContain('whole book')

    const improved = view(status({ guide: { ...GUIDE, outdated: true } }))
    expect(improved.kind === 'built' && improved.improved).toBe(true)
  })

  it('has nothing to offer a book without a file a guide can read, or an account the server will not let build', () => {
    expect(view(status({ fileId: null, textKey: null, build: { allowed: false, reason: 'no-text-file' }, estimate: undefined }))).toEqual({
      kind: 'unavailable',
    })
    expect(view(status({ canManage: false, build: { allowed: false } }))).toEqual({ kind: 'unavailable' })
  })

  it('reports a status that could not be read', () => {
    expect(view(null)).toEqual({ kind: 'failed' })
  })
})
