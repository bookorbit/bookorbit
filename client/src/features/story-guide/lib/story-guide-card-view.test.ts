import { beforeAll, describe, expect, it } from 'vitest'
import type { StoryGuideInfo, StoryGuideStatus } from '@bookorbit/types'

import { activateI18nLocale } from '@/i18n'
import { storyGuideCardView, type StoryGuideCardView } from './story-guide-card-view'
import { storyGuidePresentation, storyGuideReaderView } from './story-guide-presentation'

const NOW = new Date('2026-12-08T10:00:00')
const YEAR = NOW.getFullYear()

const GUIDE: StoryGuideInfo = {
  builtAt: `${YEAR}-11-15T12:00:00.000Z`,
  models: { fast: { connectionId: 1, model: 'gpt-6-luna' } },
  coverage: 1,
  format: 1,
  outdated: false,
  modelsChanged: false,
  counts: { people: 204, places: 101, terms: 166, ties: 77, summaries: 13 },
}
const IMPORTED: StoryGuideInfo = { ...GUIDE, models: null, origin: 'import', importedAt: `${YEAR}-12-06T12:00:00.000Z`, modelNames: [] }

function status(overrides: Partial<StoryGuideStatus> = {}): StoryGuideStatus {
  return {
    fileId: 812,
    textKey: 'a'.repeat(64),
    canManage: true,
    build: { allowed: true },
    guide: null,
    job: null,
    estimate: { words: 98_000, minutes: 13, cost: 0.17 },
    ...overrides,
  }
}

function card(value: StoryGuideStatus, { managesSettings = true, imports = true, stillTheCase = false } = {}): StoryGuideCardView {
  const presentation = storyGuidePresentation({ status: value, bookId: 7, managesSettings, imports, exports: true, stillTheCase })
  return storyGuideCardView({ presentation, status: value, reader: storyGuideReaderView(value), now: NOW })
}

/** What a person sees at a glance: the tile, the two lines and what the strip holds. */
function glance(view: StoryGuideCardView) {
  return { state: view.state, tone: view.tone, icon: view.icon, dot: view.dot, line: view.line, why: view.why, strip: view.strip?.kind ?? null }
}

describe('storyGuideCardView', () => {
  beforeAll(() => {
    activateI18nLocale('en')
  })

  it.each([
    ['not built', status(), { state: 'notBuilt', tone: 'neutral', icon: 'sparkles', dot: null, line: 'Not built yet', why: null, strip: 'build' }],
    [
      'AI off, a file still works',
      status({ build: { allowed: false, reason: 'off' }, estimate: undefined }),
      { state: 'importOnly', tone: 'neutral', icon: 'download', dot: null, line: 'AI is off on this server', why: null, strip: 'importCard' },
    ],
    [
      'checking the book',
      status({ build: { allowed: false, reason: 'checking' }, estimate: undefined }),
      { state: 'checking', tone: 'neutral', icon: 'loader', dot: null, line: 'Checking this book…', why: null, strip: null },
    ],
    [
      'too long',
      status({ build: { allowed: false, reason: 'too-long', limit: 250_000 }, estimate: undefined }),
      { state: 'cantBuild', tone: 'neutral', icon: 'ban', dot: null, line: 'Too long for this server', why: 'Over 250,000 words', strip: 'notice' },
    ],
    [
      'another file has one',
      status({
        offer: { source: { bookId: 7, fileId: 811, format: 'm4b', title: 'Carrie' }, located: 0.9, gap: true, missing: ['A', 'B'], skipped: false },
      }),
      { state: 'offer', tone: 'primary', icon: 'copy', dot: null, line: 'Another file has one', why: 'Misses 2 parts', strip: 'offer' },
    ],
    [
      'queued',
      status({ job: { kind: 'build', state: 'queued', position: 3 } }),
      { state: 'waiting', tone: 'primary', icon: 'clock', dot: null, line: 'Queued · 2 books ahead', why: null, strip: null },
    ],
    [
      'building',
      status({ job: { kind: 'build', state: 'running', phase: 'lines', done: 6, total: 22, minutesLeft: 6 } }),
      { state: 'building', tone: 'primary', icon: 'galaxy', dot: 'building', line: 'Building · 27%', why: null, strip: 'progress' },
    ],
    [
      'paused over its estimate',
      status({ job: { kind: 'build', state: 'paused', reason: 'over-estimate', done: 61, total: 100 } }),
      { state: 'paused', tone: 'warning', icon: 'pause', dot: null, line: 'Paused at 61%', why: 'Over its cost estimate', strip: 'notice' },
    ],
    [
      'paused on a quota',
      status({ job: { kind: 'build', state: 'paused', reason: 'quota', quota: { known: true, until: '2026-12-08T16:00:00' } } }),
      { state: 'paused', tone: 'warning', icon: 'pause', dot: null, line: 'Paused until 4:00 PM', why: 'AI quota is used up', strip: 'notice' },
    ],
    [
      'failed',
      status({ job: { kind: 'build', state: 'failed', reason: 'source-changed' } }),
      { state: 'failed', tone: 'destructive', icon: 'alert', dot: null, line: 'Build failed', why: 'File changed mid-build', strip: 'notice' },
    ],
    [
      'ready',
      status({ guide: GUIDE }),
      { state: 'ready', tone: 'primary', icon: 'galaxy', dot: 'ready', line: 'Ready in the apps', why: null, strip: 'counts' },
    ],
    [
      'updating beside the guide',
      status({ guide: GUIDE, job: { kind: 'update', state: 'running', phase: 'ties', done: 4, total: 8, minutesLeft: 4 } }),
      { state: 'building', tone: 'primary', icon: 'galaxy', dot: 'ready', line: 'Ready · updating', why: null, strip: 'progress' },
    ],
    [
      'update available',
      status({ guide: { ...GUIDE, outdated: true }, updateEstimate: { minutes: 17, cost: 0.25 } }),
      { state: 'update', tone: 'primary', icon: 'galaxy', dot: 'update', line: 'Ready · update available', why: null, strip: 'update' },
    ],
    [
      'imported, the earlier one kept',
      status({ guide: IMPORTED, previous: { tag: 'b'.repeat(64), imported: false, builtAt: GUIDE.builtAt, until: `${YEAR}-12-20T12:00:00.000Z` } }),
      {
        state: 'previous',
        tone: 'primary',
        icon: 'galaxy',
        dot: 'ready',
        line: 'Ready · imported Dec 6',
        why: 'Old one kept to Dec 20',
        strip: 'previous',
      },
    ],
    [
      'an import waits for a choice',
      status({ pendingImport: { id: 4, status: 'choose', fileName: 'a' } }),
      { state: 'importWaiting', tone: 'warning', icon: 'download', dot: null, line: 'Imported guide waiting', why: null, strip: 'pendingImport' },
    ],
    [
      'a reader, ready',
      status({ canManage: false, build: { allowed: false }, guide: GUIDE }),
      { state: 'readerReady', tone: 'primary', icon: 'galaxy', dot: 'ready', line: 'Ready in the apps', why: null, strip: 'counts' },
    ],
    [
      'a reader, building',
      status({ canManage: false, build: { allowed: false }, job: { kind: 'build', state: 'running' } }),
      { state: 'readerBuilding', tone: 'primary', icon: 'galaxy', dot: null, line: 'Being built for the apps', why: null, strip: null },
    ],
  ] as const)('%s', (_name, value, expected) => {
    expect(glance(card(value))).toEqual(expected)
  })

  it('turns the ring only while a guide is being built, and the icon only while something is checked', () => {
    expect(card(status({ job: { kind: 'build', state: 'running' } })).orbit).toBe(true)
    expect(card(status({ canManage: false, build: { allowed: false }, job: { kind: 'build', state: 'running' } })).orbit).toBe(true)
    expect(card(status({ guide: GUIDE })).orbit).toBe(false)
    expect(card(status({ build: { allowed: false, reason: 'checking' }, estimate: undefined })).spin).toBe(true)
    expect(card(status()).spin).toBe(false)
  })

  it('puts the pip on the tile whenever an update is available, even when another ask has the strip', () => {
    const previous = { tag: 'b'.repeat(64), imported: true, builtAt: GUIDE.builtAt, until: `${YEAR}-12-30T12:00:00.000Z` }
    const view = card(status({ guide: { ...GUIDE, outdated: true }, previous }))
    expect(glance(view)).toMatchObject({ state: 'previous', why: 'Import kept to Dec 30', strip: 'previous' })
    expect(view.pip).toBe(true)
    expect(card(status({ guide: GUIDE })).pip).toBe(false)
  })

  it('names the build beside a guide in use by what it does', () => {
    const queued = card(status({ guide: GUIDE, job: { kind: 'rebuild', state: 'queued', position: 2 } }))
    expect(glance(queued)).toMatchObject({ line: 'Ready · rebuild queued', strip: 'counts' })
    expect(queued.detail).toBe('1 book ahead')
    expect(card(status({ guide: GUIDE, job: { kind: 'update', state: 'paused', reason: 'budget', done: 1, total: 4 } })).line).toBe(
      'Update paused at 25%',
    )
    expect(card(status({ guide: GUIDE, job: { kind: 'rebuild', state: 'failed', reason: 'low-coverage' } })).line).toBe('Rebuild failed')
  })

  it('keeps the whole sentence for a tooltip and screen readers', () => {
    expect(card(status({ job: { kind: 'build', state: 'paused', reason: 'over-estimate' } })).detail).toBe(
      'Paused: this build is costing more than expected.',
    )
    expect(card(status({ build: { allowed: false, reason: 'too-long', limit: 250_000 }, estimate: undefined })).detail).toBe(
      "This book is longer than this server's limit of 250,000 words.",
    )
    expect(card(status()).detail).toBe('Powers Constellations in the BookOrbit apps.')
  })

  it('shortens what sits beside the buttons', () => {
    const build = card(status()).strip
    expect(build?.kind === 'build' && [build.note, build.noteTitle]).toEqual(['About 13 min · $0.17', 'About 13 minutes and $0.17'])
    const update = card(status({ guide: { ...GUIDE, outdated: true }, updateEstimate: { minutes: 17, cost: 0.25 } })).strip
    expect(update?.kind === 'update' && update.note).toBe('17 min · $0.25')
    const progress = card(status({ job: { kind: 'build', state: 'running', phase: 'lines', done: 6, total: 22, minutesLeft: 6 } })).strip
    expect(progress?.kind === 'progress' && [progress.phase, progress.phaseFull, progress.timeLeft]).toEqual([
      'Writing descriptions · 7 of 22',
      'Writing descriptions, chapter 7 of 22',
      '6 min left',
    ])
  })

  it('says a quota pause resumes by itself, offers to try now, and says so again when Try again found it unchanged', () => {
    const paused = status({ job: { kind: 'build', state: 'paused', reason: 'quota', quota: { known: false } } })
    const strip = card(paused).strip
    expect(strip?.kind === 'notice' && [strip.note, strip.tryNow, strip.still]).toEqual(['Resumes on its own', true, false])
    const again = card(paused, { stillTheCase: true }).strip
    expect(again?.kind === 'notice' && [again.note, again.still]).toEqual(['Still the case', true])
    expect(card(paused).line).toBe('Paused')
  })

  it('names a reset later this week by weekday and a later one by date', () => {
    const at = (until: string) => card(status({ job: { kind: 'build', state: 'paused', reason: 'quota', quota: { known: true, until } } })).line
    expect(at('2026-12-10T16:00:00')).toBe('Paused until Thu 4:00 PM')
    expect(at('2026-12-20T16:00:00')).toBe('Paused until Dec 20')
    expect(at('2026-12-01T16:00:00')).toBe('Paused')
  })

  it('moves the asks of rows that lost the strip into the menu', () => {
    const previous = { tag: 'b'.repeat(64), imported: false, builtAt: GUIDE.builtAt, until: `${YEAR}-12-30T12:00:00.000Z` }
    const failed = card(
      status({
        guide: GUIDE,
        previous,
        pendingImport: { id: 4, status: 'choose', fileName: 'a' },
        job: { kind: 'update', state: 'failed', reason: 'error' },
      }),
    )
    expect(failed.state).toBe('failed')
    expect(failed.menuExtras).toEqual(['decideImport', 'restore'])
    expect(card(status({ guide: GUIDE, previous })).menuExtras).toEqual([])
  })

  it('says how a copy differs when nothing is listed', () => {
    const offer = (gap: boolean, missing: string[]) =>
      card(status({ offer: { source: { bookId: 9, fileId: 811, format: 'epub', title: 'Dune' }, located: 0.9, gap, missing, skipped: false } }))
    expect(glance(offer(false, []))).toMatchObject({ line: 'Another copy has one', why: 'Text differs a little' })
    expect(offer(true, []).why).toBe('Misses part of the book')
    expect(offer(true, ['A']).why).toBe('Misses 1 part')
  })

  it('names a language the server knows', () => {
    const language = (detail: { language?: string }) =>
      card(status({ build: { allowed: false, reason: 'language', languages: ['en'], ...detail }, estimate: undefined }))
    expect(glance(language({ language: 'pt' }))).toMatchObject({ line: 'Language not supported', why: 'Book is in Portuguese', strip: null })
    expect(language({}).why).toBeNull()
  })

  it('keeps the test ids the lines had before', () => {
    expect(card(status({ guide: GUIDE })).lineTestId).toBe('story-guide-ready')
    expect(card(status({ job: { kind: 'build', state: 'queued', position: 1 } })).lineTestId).toBe('story-guide-waiting')
    expect(card(status({ canManage: false, build: { allowed: false }, job: { kind: 'build', state: 'running' } })).lineTestId).toBe(
      'story-guide-reader-building',
    )
    expect(card(status()).lineTestId).toBeNull()
  })
})
