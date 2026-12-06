import { describe, expect, it } from 'vitest'
import type { StoryGuideInfo, StoryGuideJob, StoryGuideStatus } from '@bookorbit/types'

import {
  isStoryGuideBuilding,
  isStoryGuideChecking,
  isStoryGuideImporting,
  storyGuideMenu,
  storyGuidePresentation,
  storyGuideReaderView,
  type StoryGuidePresentationInput,
} from './story-guide-presentation'

const GUIDE: StoryGuideInfo = {
  builtAt: '2026-11-09T18:20:00.000Z',
  models: { careful: { connectionId: 1, model: 'gpt-6.1-terra' }, fast: { connectionId: 1, model: 'gpt-6-luna' } },
  coverage: 1,
  format: 1,
  outdated: false,
  modelsChanged: false,
}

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

function job(overrides: Partial<StoryGuideJob>): StoryGuideJob {
  return { kind: 'build', state: 'running', phase: 'lines', ...overrides }
}

function present(value: StoryGuideStatus | null, options: Omit<StoryGuidePresentationInput, 'status'> = {}) {
  return storyGuidePresentation({ status: value, ...options })
}

describe('storyGuidePresentation', () => {
  it('shows nothing without a status, and nothing to someone who cannot manage guides', () => {
    expect(present(null)).toEqual({ rows: [], menu: [], builtNote: null, canPublish: false })
    const reader = status({ canManage: false, build: { allowed: false }, guide: { ...GUIDE, models: undefined }, job: job({ state: 'running' }) })
    expect(present(reader)).toEqual({ rows: [], menu: [], builtNote: null, canPublish: false })
  })

  it('offers the build card and Build in the menu when nothing is built and building is allowed', () => {
    const result = present(status())
    expect(result.rows).toEqual([{ kind: 'buildCard', estimate: { words: 98_000, minutes: 6, cost: 0.1 }, canImport: false }])
    expect(result.menu).toEqual(['build'])
    expect(result.builtNote).toBeNull()
  })

  it('shows "Checking this book" while the server has not read the file, with no menu', () => {
    const result = present(status({ build: { allowed: false, reason: 'checking' }, estimate: undefined }))
    expect(result.rows).toEqual([{ kind: 'checking' }])
    expect(result.menu).toEqual([])
  })

  it('shows nothing at all for a book with no file a guide reads', () => {
    expect(present(status({ build: { allowed: false, reason: 'no-text-file' }, estimate: undefined }))).toEqual({
      rows: [],
      menu: [],
      builtNote: null,
      canPublish: false,
    })
  })

  it('names the book language and the supported ones for a book in another language, with no actions', () => {
    const result = present(status({ build: { allowed: false, reason: 'language', language: 'pt', languages: ['en', 'es'] }, estimate: undefined }))
    expect(result).toEqual({
      rows: [
        {
          kind: 'notice',
          title: 'storyGuide',
          notice: { kind: 'language', language: 'pt', languages: ['en', 'es'] },
          actions: [],
          settingsHint: false,
          stillTheCase: false,
        },
      ],
      menu: [],
      builtNote: null,
      canPublish: false,
    })
    const older = present(status({ build: { allowed: false, reason: 'language' }, estimate: undefined }), { managesSettings: true })
    expect(older.rows[0]).toMatchObject({ notice: { kind: 'language', language: null, languages: [] }, settingsHint: false })
  })

  it.each([
    ['too-short', { kind: 'tooShort' }, false],
    ['too-large', { kind: 'tooLarge' }, false],
    ['unreadable', { kind: 'unreadable' }, false],
    ['off', { kind: 'turnedOff' }, true],
    ['something-new', { kind: 'couldNotBuild' }, false],
  ] as const)('explains a book that cannot be built (%s), with no actions', (reason, notice, fixable) => {
    const value = status({ build: { allowed: false, reason: reason as 'too-short' }, estimate: undefined })
    expect(present(value).rows).toEqual([{ kind: 'notice', title: 'storyGuide', notice, actions: [], settingsHint: false, stillTheCase: false }])
    expect(present(value).menu).toEqual([])
    expect(present(value, { managesSettings: true }).rows[0]).toMatchObject({ settingsHint: fixable })
  })

  it("carries the server's word limit for a book that is too long", () => {
    const value = status({ build: { allowed: false, reason: 'too-long', limit: 250_000 }, estimate: undefined })
    expect(present(value, { managesSettings: true }).rows).toEqual([
      { kind: 'notice', title: 'storyGuide', notice: { kind: 'tooLong', limit: 250_000 }, actions: [], settingsHint: true, stillTheCase: false },
    ])
  })

  it('shows a queued build with the books ahead and Cancel build', () => {
    const result = present(status({ job: job({ state: 'queued', phase: null, position: 3 }) }))
    expect(result.rows).toEqual([{ kind: 'waiting', title: 'storyGuide', ahead: 2 }])
    expect(result.menu).toEqual(['cancelBuild'])
  })

  it('leaves out the books ahead when the build is next', () => {
    expect(present(status({ job: job({ state: 'queued', phase: null, position: 1 }) })).rows).toEqual([
      { kind: 'waiting', title: 'storyGuide', ahead: null },
    ])
  })

  it('shows a running build with its phase, progress and time left', () => {
    const result = present(status({ job: job({ state: 'running', phase: 'lines', done: 11, total: 34, minutesLeft: 3 }) }))
    expect(result.rows).toEqual([
      { kind: 'progress', title: 'storyGuide', phase: { kind: 'writing', chapter: 12, total: 34 }, fraction: 11 / 34, minutesLeft: 3 },
    ])
    expect(result.menu).toEqual(['cancelBuild'])
  })

  it.each([
    ['text', { kind: 'reading' }],
    ['names', { kind: 'findingNames' }],
    ['merge', { kind: 'findingNames' }],
    ['review', { kind: 'checkingWho' }],
    ['ties', { kind: 'findingTies' }],
    ['assemble', { kind: 'finishing' }],
    ['something-new', { kind: 'building' }],
    [null, { kind: 'building' }],
  ] as const)('names the %s phase', (phase, expected) => {
    expect(present(status({ job: job({ phase, done: 1, total: 4 }) })).rows[0]).toMatchObject({ phase: expected })
  })

  it('counts the chapters while summaries are written, and drops the numbers when the counts are missing', () => {
    expect(present(status({ job: job({ phase: 'summaries', done: 1, total: 4 }) })).rows[0]).toMatchObject({
      phase: { kind: 'summarizing', chapter: 2, total: 4 },
    })
    expect(present(status({ job: job({ phase: 'summaries' }) })).rows[0]).toMatchObject({
      phase: { kind: 'summarizing', chapter: null, total: null },
    })
  })

  it('writes descriptions without chapter numbers when the counts are missing, and shows no bar', () => {
    expect(present(status({ job: job({ phase: 'lines' }) })).rows[0]).toMatchObject({
      phase: { kind: 'writing', chapter: null, total: null },
      fraction: null,
      minutesLeft: null,
    })
  })

  it('treats a job state this version does not know as still building', () => {
    const value = status({ job: job({ state: 'resuming' as StoryGuideJob['state'], phase: 'ties' }) })
    expect(present(value).rows[0]).toMatchObject({ kind: 'progress' })
    expect(present(value).menu).toEqual(['cancelBuild'])
    expect(isStoryGuideBuilding(value)).toBe(true)
  })

  it.each([
    ['budget', 'pausedBudget', true],
    ['provider-auth', 'pausedProviderAuth', true],
    ['provider-down', 'pausedProviderDown', false],
    ['model-missing', 'pausedModelMissing', true],
    ['slot-empty', 'pausedSlotEmpty', true],
    ['off', 'pausedOff', true],
  ] as const)('explains a build paused for %s, with Try again', (reason, notice, fixable) => {
    const value = status({ job: job({ state: 'paused', reason }) })
    expect(present(value).rows).toEqual([
      { kind: 'notice', title: 'storyGuide', notice: { kind: notice }, actions: ['retry'], settingsHint: false, stillTheCase: false },
    ])
    expect(present(value).menu).toEqual(['retry', 'cancelBuild'])
    expect(present(value, { managesSettings: true }).rows[0]).toMatchObject({ settingsHint: fixable })
  })

  it('explains a build waiting on a used-up quota, which the server sends as provider-down for older apps', () => {
    const until = '2026-12-01T18:40:00.000Z'
    const value = status({ job: job({ state: 'paused', reason: 'provider-down', quota: { until, known: true } }) })
    expect(present(value, { managesSettings: true }).rows).toEqual([
      { kind: 'notice', title: 'storyGuide', notice: { kind: 'pausedQuota', until }, actions: ['retry'], settingsHint: false, stillTheCase: false },
    ])
    expect(present(value).menu).toEqual(['retry', 'cancelBuild'])
  })

  it('leaves out a reset time the provider did not give, and reads a bare quota reason too', () => {
    const checking = status({ job: job({ state: 'paused', reason: 'provider-down', quota: { until: '2026-12-01T13:15:00.000Z', known: false } }) })
    expect(present(checking).rows[0]).toMatchObject({ notice: { kind: 'pausedQuota', until: null } })
    const ended = status({ job: job({ state: 'paused', reason: 'provider-down', quota: {} }) })
    expect(present(ended).rows[0]).toMatchObject({ notice: { kind: 'pausedQuota', until: null } })
    const bare = status({ job: job({ state: 'paused', reason: 'quota' }) })
    expect(present(bare).rows[0]).toMatchObject({ notice: { kind: 'pausedQuota', until: null } })
  })

  it('says a build gave up on the quota instead of that it could not be built', () => {
    const value = status({ job: job({ state: 'failed', reason: 'provider-down', quota: {} }) })
    expect(present(value).rows).toEqual([
      {
        kind: 'notice',
        title: 'storyGuide',
        notice: { kind: 'quotaGaveUp' },
        actions: ['retry', 'dismiss'],
        settingsHint: false,
        stillTheCase: false,
      },
    ])
  })

  it('offers Continue and Cancel build for a build costing more than estimated', () => {
    const value = status({ job: job({ state: 'paused', reason: 'over-estimate' }) })
    expect(present(value).rows).toEqual([
      {
        kind: 'notice',
        title: 'storyGuide',
        notice: { kind: 'pausedOverEstimate' },
        actions: ['keepBuilding', 'cancelBuild'],
        settingsHint: false,
        stillTheCase: false,
      },
    ])
    expect(present(value).menu).toEqual(['keepBuilding', 'cancelBuild'])
  })

  it("offers Resume and Cancel build for someone's pause from the AI area", () => {
    const value = status({ job: job({ state: 'paused', reason: 'user' }) })
    expect(present(value, { managesSettings: true }).rows).toEqual([
      {
        kind: 'notice',
        title: 'storyGuide',
        notice: { kind: 'pausedUser' },
        actions: ['resume', 'cancelBuild'],
        settingsHint: false,
        stillTheCase: false,
      },
    ])
    expect(present(value).menu).toEqual(['resume', 'cancelBuild'])
  })

  it('reads a paused reason it does not know as a failure, and says when Try again found the same cause', () => {
    const value = status({ job: job({ state: 'paused', reason: 'something-new' }) })
    expect(present(value, { stillTheCase: true }).rows).toEqual([
      { kind: 'notice', title: 'storyGuide', notice: { kind: 'couldNotBuild' }, actions: ['retry'], settingsHint: false, stillTheCase: true },
    ])
  })

  it.each([
    ['low-coverage', 'lowCoverage', true],
    ['requester', 'requester', false],
    ['source-changed', 'sourceChanged', false],
    ['unreadable', 'unreadable', false],
    ['error', 'couldNotBuild', false],
    ['something-new', 'couldNotBuild', false],
    [null, 'couldNotBuild', false],
  ] as const)('explains a build that failed for %s, with Try again and Dismiss', (reason, notice, fixable) => {
    const value = status({ job: job({ state: 'failed', reason }) })
    expect(present(value).rows).toEqual([
      { kind: 'notice', title: 'storyGuide', notice: { kind: notice }, actions: ['retry', 'dismiss'], settingsHint: false, stillTheCase: false },
    ])
    expect(present(value).menu).toEqual(['retry', 'dismiss'])
    expect(present(value, { managesSettings: true }).rows[0]).toMatchObject({ settingsHint: fixable })
  })

  it('offers Rebuild and Delete for a built guide, and notes when and with which models it was built', () => {
    const result = present(status({ guide: GUIDE }))
    expect(result.rows).toEqual([])
    expect(result.menu).toEqual(['rebuild', 'delete'])
    expect(result.builtNote).toEqual({
      builtAt: new Date('2026-11-09T18:20:00.000Z'),
      models: ['gpt-6-luna', 'gpt-6.1-terra'],
      coverage: 1,
      from: null,
      importedAt: null,
    })
  })

  it('names a model once when both slots used it', () => {
    const models = { fast: { connectionId: 1, model: 'gpt-6-luna' }, careful: { connectionId: 2, model: 'gpt-6-luna' } }
    expect(present(status({ guide: { ...GUIDE, models } })).builtNote?.models).toEqual(['gpt-6-luna'])
  })

  it.each([
    ['outdated', { outdated: true }],
    ['built with other models', { modelsChanged: true }],
  ])('offers Update for a guide that is %s', (_label, change) => {
    const result = present(status({ guide: { ...GUIDE, ...change }, updateEstimate: { minutes: 2, cost: 0.03 } }))
    expect(result.rows).toEqual([{ kind: 'update' }])
    expect(result.menu).toEqual(['update', 'rebuild', 'delete'])
  })

  it('offers only Delete for a guide when building is not allowed', () => {
    const result = present(status({ guide: { ...GUIDE, outdated: true }, build: { allowed: false, reason: 'off' }, estimate: undefined }))
    expect(result.rows).toEqual([])
    expect(result.menu).toEqual(['delete'])
  })

  it.each([
    ['rebuild', 'rebuilding'],
    ['update', 'updating'],
  ] as const)('titles a %s beside the guide in use, which stays deletable', (kind, title) => {
    const queued = present(status({ guide: GUIDE, job: job({ kind, state: 'queued', phase: null, position: 1 }) }))
    expect(queued.rows).toEqual([{ kind: 'waiting', title, ahead: null }])
    expect(queued.menu).toEqual(['cancelBuild', 'delete'])
    const running = present(status({ guide: GUIDE, job: job({ kind, state: 'running', phase: 'ties', done: 1, total: 2, minutesLeft: 1 }) }))
    expect(running.rows[0]).toMatchObject({ kind: 'progress', title })
    expect(running.builtNote).not.toBeNull()
    const failed = present(status({ guide: GUIDE, job: job({ kind, state: 'failed', reason: 'error' }) }))
    expect(failed.rows[0]).toMatchObject({ kind: 'notice', title })
    expect(failed.menu).toEqual(['retry', 'dismiss', 'delete'])
  })
})

describe('a guide of another copy', () => {
  const source = { bookId: 8, fileId: 40, format: 'epub', title: 'Dune' }
  const offer = { source, located: 0.94, gap: true, missing: ['Chapter 4'], skipped: false }

  it('is named by its file in the same book, and by its book otherwise', () => {
    const copied = status({ guide: { ...GUIDE, origin: 'copy', source } })
    expect(present(copied, { bookId: 8 }).builtNote?.from).toEqual({ format: 'epub', book: null })
    expect(present(copied, { bookId: 3 }).builtNote?.from).toEqual({ format: 'epub', book: { id: 8, title: 'Dune' } })
    expect(present(status({ guide: { ...GUIDE, origin: 'copy' } })).builtNote?.from).toBe('unknown')
    expect(present(status({ guide: GUIDE })).builtNote?.from).toBeNull()
  })

  it('is offered instead of a build, which stays in the menu', () => {
    const result = present(status({ offer }), { bookId: 8 })
    expect(result.rows).toEqual([{ kind: 'offer', from: { format: 'epub', book: null }, gap: true, missing: ['Chapter 4'] }])
    expect(result.menu).toEqual(['useOffer', 'build'])
  })

  it('is offered even when nothing can be built here', () => {
    const result = present(status({ offer, build: { allowed: false, reason: 'off' }, estimate: undefined }))
    expect(result.rows.map((row) => row.kind)).toEqual(['offer'])
    expect(result.menu).toEqual(['useOffer'])
  })

  it('stays in the menu once somebody said no', () => {
    const result = present(status({ offer: { ...offer, skipped: true } }))
    expect(result.rows.map((row) => row.kind)).toEqual(['buildCard'])
    expect(result.menu).toEqual(['useOffer', 'build'])
  })
})

describe('guides as files', () => {
  const FILES = { exports: true, imports: true }
  const IMPORTED: StoryGuideInfo = {
    ...GUIDE,
    models: null,
    origin: 'import',
    importedAt: '2026-12-02T10:00:00.000Z',
    modelNames: ['gpt-6.1-terra', 'gpt-6-luna'],
  }
  const previous = { tag: 'b'.repeat(64), imported: false, builtAt: '2026-08-14T12:00:00.000Z', until: '2027-01-01T10:00:00.000Z' }

  it('offers Import beside Build, and by itself where this server builds none', () => {
    const result = present(status(), FILES)
    expect(result.rows).toEqual([{ kind: 'buildCard', estimate: { words: 98_000, minutes: 6, cost: 0.1 }, canImport: true }])
    expect(result.menu).toEqual(['build', 'import'])
    const off = status({ build: { allowed: false, reason: 'off' }, estimate: undefined })
    expect(present(off, FILES)).toMatchObject({ rows: [{ kind: 'importCard', settingsHint: false }], menu: ['import'] })
    expect(present(off, { ...FILES, managesSettings: true }).rows).toEqual([{ kind: 'importCard', settingsHint: true }])
    expect(present(off).rows).toMatchObject([{ kind: 'notice', notice: { kind: 'turnedOff' } }])
  })

  it('takes a guide for a book that is too long to build one for, but not for one that has no use for it', () => {
    const tooLong = present(status({ build: { allowed: false, reason: 'too-long', limit: 400_000 }, estimate: undefined }), FILES)
    expect(tooLong.rows).toMatchObject([{ kind: 'notice', notice: { kind: 'tooLong' }, actions: ['import'] }])
    expect(tooLong.menu).toEqual(['import'])
    for (const reason of ['no-text-file', 'checking', 'language', 'too-short', 'too-large', 'unreadable'] as const) {
      const result = present(status({ build: { allowed: false, reason }, estimate: undefined }), FILES)
      const offered = result.rows.flatMap((row) => (row.kind === 'notice' ? row.actions : []))
      expect({ reason, menu: result.menu, offered }).toEqual({ reason, menu: [], offered: [] })
    }
  })

  it('has Export and Import in the menu of a guide, and no import while one is being built', () => {
    expect(present(status({ guide: GUIDE }), FILES).menu).toEqual(['rebuild', 'export', 'import', 'delete'])
    expect(present(status({ guide: GUIDE }), { exports: true }).menu).toEqual(['rebuild', 'export', 'delete'])
    const building = status({ guide: GUIDE, job: job({ kind: 'update' }), previous, pendingImport: { id: 4, status: 'choose', fileName: 'a' } })
    expect(present(building, FILES)).toMatchObject({ rows: [{ kind: 'progress' }], menu: ['cancelBuild', 'export', 'delete'] })
    expect(present(status({ guide: GUIDE, job: job({ state: 'failed', reason: 'error' }) }), FILES).menu).toEqual([
      'retry',
      'dismiss',
      'export',
      'import',
      'delete',
    ])
  })

  it('says when a guide was imported and which models built it, and offers the earlier one', () => {
    const result = present(status({ guide: IMPORTED, previous }), FILES)
    expect(result.rows).toEqual([{ kind: 'previous', imported: false, until: new Date(previous.until) }])
    expect(result.builtNote).toMatchObject({
      models: ['gpt-6.1-terra', 'gpt-6-luna'],
      from: null,
      importedAt: new Date('2026-12-02T10:00:00.000Z'),
    })
    expect(present(status({ guide: IMPORTED, previous }), { exports: true }).rows).toEqual([])
    expect(present(status({ previous }), FILES).rows.map((row) => row.kind)).toEqual(['buildCard', 'previous'])
  })

  it('offers to publish a guide this server holds, but never one that came from an imported file', () => {
    expect(present(status({ guide: GUIDE }), FILES).canPublish).toBe(true)
    expect(present(status({ guide: { ...GUIDE, origin: 'copy' } }), FILES).canPublish).toBe(true)
    expect(present(status({ guide: IMPORTED }), FILES).canPublish).toBe(false)
    expect(present(status({ guide: IMPORTED }), FILES).menu).toContain('export')
    expect(present(status({ guide: GUIDE })).canPublish).toBe(false)
    expect(present(status()).canPublish).toBe(false)
  })

  it('shows an import that is being checked or waits for a decision, in place of the build card', () => {
    const pendingImport = { id: 4, status: 'checking', fileName: 'a.storyguide' } as const
    const checking = status({ pendingImport })
    expect(present(checking, FILES)).toMatchObject({
      rows: [{ kind: 'pendingImport', id: 4, checking: true, hasGuide: false }],
      menu: ['build', 'import'],
    })
    expect(isStoryGuideImporting(checking)).toBe(true)
    const waiting = status({ guide: { ...GUIDE, outdated: true }, pendingImport: { ...pendingImport, status: 'choose' } })
    expect(present(waiting, FILES).rows).toEqual([{ kind: 'pendingImport', id: 4, checking: false, hasGuide: true }, { kind: 'update' }])
    expect(isStoryGuideImporting(waiting)).toBe(false)
    expect(isStoryGuideImporting(null)).toBe(false)
  })
})

describe('isStoryGuideBuilding and isStoryGuideChecking', () => {
  it('polls only while a job is queued or running', () => {
    expect(isStoryGuideBuilding(null)).toBe(false)
    expect(isStoryGuideBuilding(status())).toBe(false)
    expect(isStoryGuideBuilding(status({ job: job({ state: 'queued' }) }))).toBe(true)
    expect(isStoryGuideBuilding(status({ job: job({ state: 'running' }) }))).toBe(true)
    expect(isStoryGuideBuilding(status({ job: job({ state: 'paused' }) }))).toBe(false)
    expect(isStoryGuideBuilding(status({ job: job({ state: 'failed' }) }))).toBe(false)
  })

  it('checks again only while the file has not been read and nothing else is known', () => {
    expect(isStoryGuideChecking(status({ build: { allowed: false, reason: 'checking' } }))).toBe(true)
    expect(isStoryGuideChecking(status({ build: { allowed: false, reason: 'too-short' } }))).toBe(false)
    expect(isStoryGuideChecking(status({ build: { allowed: false, reason: 'checking' }, guide: GUIDE }))).toBe(false)
  })
})

describe('storyGuideMenu', () => {
  const FILES = { exports: true, imports: true }
  const IMPORTED_GUIDE: StoryGuideInfo = { ...GUIDE, origin: 'import', importedAt: '2026-12-02T10:00:00.000Z' }

  it('puts the explainer first and Publish beside Export when there is a guide', () => {
    expect(storyGuideMenu(present(status({ guide: GUIDE }), FILES))).toEqual(['howItWorks', 'rebuild', 'export', 'publish', 'import', 'delete'])
  })

  it('says Copy link where the guide has been published already', () => {
    expect(storyGuideMenu(present(status({ guide: GUIDE }), FILES), true)).toEqual([
      'howItWorks',
      'rebuild',
      'export',
      'copyLink',
      'import',
      'delete',
    ])
  })

  it('has no explainer and no Publish where there is no guide, and the same menu as before', () => {
    expect(storyGuideMenu(present(status()))).toEqual(['build'])
    expect(storyGuideMenu(present(status(), FILES))).toEqual(['build', 'import'])
  })

  it('explains an imported guide but never offers to publish it', () => {
    const items = storyGuideMenu(present(status({ guide: IMPORTED_GUIDE }), FILES))
    expect(items[0]).toBe('howItWorks')
    expect(items).not.toContain('publish')
    expect(items).toContain('export')
  })

  it('does not offer Publish where the server writes no files', () => {
    expect(storyGuideMenu(present(status({ guide: GUIDE })))).toEqual(['howItWorks', 'rebuild', 'delete'])
  })

  it('leaves the menu of the presentation itself as it was', () => {
    const presentation = present(status({ guide: GUIDE }), FILES)
    storyGuideMenu(presentation)
    expect(presentation.menu).toEqual(['rebuild', 'export', 'import', 'delete'])
  })
})

describe('storyGuideReaderView', () => {
  const COUNTS = { people: 29, places: 24, terms: 16, ties: 31, summaries: 14 }
  const reader = (overrides: Partial<StoryGuideStatus> = {}) =>
    status({ canManage: false, build: { allowed: false }, estimate: undefined, ...overrides })

  it('shows a ready guide with what it holds and how much of the book it covers', () => {
    const guide: StoryGuideInfo = { builtAt: GUIDE.builtAt, coverage: 0.91, format: 1, outdated: false, modelsChanged: false, counts: COUNTS }
    expect(storyGuideReaderView(reader({ guide }))).toEqual({ kind: 'ready', counts: COUNTS, coverage: 0.91 })
  })

  it('shows a ready guide from a server that does not count, without counts', () => {
    const guide: StoryGuideInfo = { builtAt: GUIDE.builtAt, coverage: 1, format: 1, outdated: false, modelsChanged: false }
    expect(storyGuideReaderView(reader({ guide }))).toEqual({ kind: 'ready', counts: null, coverage: 1 })
  })

  it('shows a guide that is on its way, whether it waits, runs or is paused, and the guide in use while one is updated', () => {
    for (const state of ['queued', 'running', 'paused'] as const)
      expect(storyGuideReaderView(reader({ job: job({ state }) }))).toEqual({ kind: 'building' })
    const guide: StoryGuideInfo = { builtAt: GUIDE.builtAt, coverage: 1, format: 1, outdated: false, modelsChanged: false, counts: COUNTS }
    expect(storyGuideReaderView(reader({ guide, job: job({ state: 'running', kind: 'update' }) }))).toMatchObject({ kind: 'ready' })
  })

  it('shows nothing for a book with no guide, one whose build failed, or without a status', () => {
    expect(storyGuideReaderView(reader())).toBeNull()
    expect(storyGuideReaderView(reader({ job: job({ state: 'failed' }) }))).toBeNull()
    expect(storyGuideReaderView(null)).toBeNull()
  })

  it('is for readers only: someone who can build guides has the presentation instead', () => {
    expect(storyGuideReaderView(status({ guide: GUIDE }))).toBeNull()
  })

  it('carries nothing about who built a guide, with what or at what cost', () => {
    const guide: StoryGuideInfo = { ...GUIDE, counts: COUNTS, modelNames: ['secret-model'], copies: 3, orphanedFixes: 2 }
    const view = storyGuideReaderView(reader({ guide }))
    expect(Object.keys(view ?? {}).sort()).toEqual(['counts', 'coverage', 'kind'])
    expect(JSON.stringify(view)).not.toMatch(/gpt|secret-model|copies|orphaned/)
  })
})
