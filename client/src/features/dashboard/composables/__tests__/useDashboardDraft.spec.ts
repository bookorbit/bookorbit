import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import type { ScrollerConfig } from '@bookorbit/types'

const mocks = vi.hoisted(() => ({
  widgets: null as unknown as { value: unknown[] },
  libraryIds: null as unknown as { value: number[] | null },
  scrollers: null as unknown as { value: ScrollerConfig[] },
  shelfLayout: null as unknown as { value: string },
  shelvesChosen: null as unknown as { value: boolean },
  sync: null as unknown as { value: boolean },
  mayRequest: true,
  saveWidgets: vi.fn<(...args: unknown[]) => Promise<void>>(),
  resetWidgets: vi.fn<(...args: unknown[]) => Promise<void>>(),
  saveLibraryScope: vi.fn<(...args: unknown[]) => Promise<void>>(),
  saveShelfSettings: vi.fn<(...args: unknown[]) => Promise<void>>(),
}))

vi.mock('@/features/auth/composables/usePermissions', () => ({ usePermissions: () => ({ hasPermission: () => mocks.mayRequest }) }))
vi.mock('../useDashboardWidgets', () => ({
  useDashboardWidgets: () => ({
    widgets: mocks.widgets,
    libraryIds: mocks.libraryIds,
    saveWidgets: mocks.saveWidgets,
    resetWidgets: mocks.resetWidgets,
    saveLibraryScope: mocks.saveLibraryScope,
  }),
}))
vi.mock('../useDashboardConfig', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../useDashboardConfig')>()),
  useDashboardConfig: () => ({
    scrollers: mocks.scrollers,
    shelfLayout: mocks.shelfLayout,
    shelvesChosen: mocks.shelvesChosen,
    syncAcrossSessions: mocks.sync,
    saveShelfSettings: mocks.saveShelfSettings,
    MAX_SCROLLERS: 3,
  }),
}))

import { cardItem, shelfItem } from '../../lib/board-order'
import { DEFAULT_WIDGETS } from '../../lib/widget-lineup'
import { useDashboardDraft } from '../useDashboardDraft'

const shelf = (id: string, type: ScrollerConfig['type'], overrides: Partial<ScrollerConfig> = {}): ScrollerConfig => ({
  id,
  type,
  label: type,
  enabled: true,
  order: 1,
  limit: 20,
  rows: 1,
  ...overrides,
})
const added = shelf('2', 'recently-added')
const wanted = shelf('6', 'want-to-read', { enabled: false, rows: 3 })

function draftOf(...items: Parameters<ReturnType<typeof useDashboardDraft>['begin']>[0]) {
  const draft = useDashboardDraft()
  draft.begin(items)
  return draft
}
const keys = (draft: ReturnType<typeof useDashboardDraft>) => draft.items.value.map((item) => item.key)

describe('useDashboardDraft', () => {
  beforeEach(() => {
    mocks.widgets = ref(DEFAULT_WIDGETS.map((widget) => ({ ...widget })))
    mocks.libraryIds = ref(null)
    mocks.scrollers = ref([added, wanted])
    mocks.shelfLayout = ref('wide')
    mocks.shelvesChosen = ref(true)
    mocks.sync = ref(false)
    mocks.mayRequest = true
    for (const save of [mocks.saveWidgets, mocks.resetWidgets, mocks.saveLibraryScope, mocks.saveShelfSettings]) save.mockReset().mockResolvedValue()
  })

  it('offers discovery only when allowed, independently of the library shelf limit', () => {
    const unavailable = draftOf()
    expect(unavailable.spareShelfTypes.value).not.toContain('discovery')
    expect(unavailable.addShelf('discovery', 0)).toBeNull()
    const draft = useDashboardDraft(ref(true))
    draft.begin([shelfItem(added), shelfItem(shelf('3', 'random')), shelfItem(shelf('4', 'continue-reading'))])
    expect(draft.isFull.value).toBe(true)
    expect(draft.addShelf('discovery', 0)).toBeTruthy()
    expect(draft.addShelf('discovery', 1)).toBeNull()
    draft.reset()
    expect(keys(draft)).toContain('shelf-discovery')
  })

  it('preserves the position of an unavailable shelf through other edits', async () => {
    const saved = shelf('discovery', 'discovery', { after: 1 })
    mocks.scrollers.value = [saved, added]
    const draft = draftOf(cardItem('reading-goal'), shelfItem(added))
    draft.setShelfRows('shelf-2', 2)
    await draft.save()
    expect(mocks.saveShelfSettings).toHaveBeenCalledWith([saved, expect.objectContaining({ rows: 2 })], 'wide', false)
  })

  it('offers what is not on the page, and takes back what is removed', () => {
    const draft = draftOf(cardItem('reading-goal'), shelfItem(added))
    expect(draft.spareCards.value).not.toContain('reading-goal')
    expect(draft.spareShelfTypes.value).not.toContain('recently-added')

    draft.remove('card-reading-goal')
    draft.remove('shelf-2')

    expect(draft.spareCards.value).toContain('reading-goal')
    expect(draft.spareShelfTypes.value).toContain('recently-added')
    expect(draft.isDirty.value).toBe(true)
  })

  it('offers the requests card only to a reader who may request books', () => {
    expect(draftOf().spareCards.value).toContain('on-its-way')
    mocks.mayRequest = false
    expect(draftOf().spareCards.value).not.toContain('on-its-way')
  })

  it('gives a shelf back the size it had, and a new one an id of its own', () => {
    const draft = draftOf(shelfItem(added))

    expect(draft.addShelf('want-to-read', 0)).toBe('shelf-6')
    expect(draft.items.value[0]).toMatchObject({ shelf: { enabled: true, rows: 3 } })
    expect(draft.addShelf('smart-scope', 2, { id: 42, name: 'Unread Favorites' })).toBe('shelf-7')
    expect(draft.items.value[2]).toMatchObject({ shelf: { label: 'Unread Favorites', smartScopeId: 42 } })
  })

  it('holds each Smart Scope and collection once, and forgets one that is taken off', () => {
    const draft = draftOf()
    const key = draft.addShelf('collection', 0, { id: 42, name: 'Summer 2026' })!
    draft.addShelf('smart-scope', 1, { id: 7, name: 'Unread' })

    expect(draft.items.value[0]).toMatchObject({ shelf: { type: 'collection', label: 'Summer 2026', collectionId: 42 } })
    expect([draft.showsList('collection', 42), draft.showsList('smart-scope', 7)]).toEqual([true, true])
    expect([draft.showsList('collection', 7), draft.showsList('smart-scope', 42)]).toEqual([false, false])
    expect(draft.spareShelfTypes.value).not.toContain('collection')

    draft.remove(key)
    expect(draft.showsList('collection', 42)).toBe(false)
    expect(draft.addShelf('collection', 0, { id: 43, name: 'Winter' })).not.toBeNull()
    expect(draft.items.value[0]).toMatchObject({ shelf: { label: 'Winter', collectionId: 43 } })
  })

  it('adds no more shelves than the dashboard holds', () => {
    const draft = draftOf(shelfItem(added))
    draft.addShelf('random', 1)
    draft.addShelf('continue-reading', 2)

    expect(draft.isFull.value).toBe(true)
    expect(draft.addShelf('continue-listening', 3)).toBeNull()
    expect(draft.items.value).toHaveLength(3)
  })

  it('saves the order of the page, with what was left off it switched off', async () => {
    const draft = draftOf(cardItem('reading-goal'), shelfItem(added), cardItem('your-week'))
    draft.reorder(['card-your-week', 'card-reading-goal', 'shelf-2'])
    draft.setShelfRows('shelf-2', 2)

    await draft.save()

    const [widgets] = mocks.saveWidgets.mock.calls[0] as [Array<{ type: string; enabled: boolean; order: number }>]
    expect(widgets.filter((widget) => widget.enabled).map((widget) => widget.type)).toEqual(['your-week', 'reading-goal'])
    expect(widgets.map((widget) => widget.type).sort()).toEqual(DEFAULT_WIDGETS.map((widget) => widget.type).sort())
    expect(widgets.map((widget) => widget.order)).toEqual(widgets.map((_, index) => index + 1))
    const [shelves] = mocks.saveShelfSettings.mock.calls[0] as [ScrollerConfig[]]
    expect(shelves).toMatchObject([
      { id: '2', enabled: true, rows: 2, after: 2 },
      { id: '6', enabled: false, rows: 3 },
    ])
  })

  it('gives the page back to the defaults on a reset, instead of saving them', async () => {
    const draft = draftOf(cardItem('reading-goal'))
    draft.reset()
    expect(keys(draft).slice(0, 8)).toEqual([
      'card-currently-reading',
      'card-highlight-of-the-day',
      'card-reading-goal',
      'card-pick-for-me',
      'card-reading-streak',
      'card-your-authors',
      'shelf-3',
      'card-your-week',
    ])

    await draft.save()

    expect(mocks.resetWidgets).toHaveBeenCalledWith(null)
    expect(mocks.saveShelfSettings).toHaveBeenCalledWith(null, 'two-columns', false)
    expect(mocks.saveWidgets).not.toHaveBeenCalled()
  })

  it('keeps two shelves side by side after a reset where the page has room for them', () => {
    const draft = draftOf(cardItem('reading-goal'))
    draft.options.value = { ...draft.options.value, shelfLayout: 'wide' }
    draft.reset((layout) => (layout === 'two-columns' ? 2 : 1))

    expect(draft.options.value.shelfLayout).toBe('two-columns')
    expect(keys(draft).slice(6, 8)).toEqual(['shelf-3', 'shelf-2'])
  })

  it('saves a change made after a reset', async () => {
    const draft = draftOf()
    draft.reset()
    draft.remove('card-reading-goal')

    await draft.save()

    expect(mocks.resetWidgets).not.toHaveBeenCalled()
    expect(mocks.saveWidgets).toHaveBeenCalledTimes(1)
  })

  it('saves nothing when nothing was changed, so a page that fills as you read keeps doing so', async () => {
    const draft = draftOf(cardItem('reading-goal'), shelfItem(added))
    expect(draft.isDirty.value).toBe(false)

    await draft.save()

    for (const save of [mocks.saveWidgets, mocks.resetWidgets, mocks.saveLibraryScope, mocks.saveShelfSettings]) expect(save).not.toHaveBeenCalled()
  })

  it('saves options without fixing the arrangement', async () => {
    mocks.shelvesChosen.value = false
    const draft = draftOf(cardItem('reading-goal'), shelfItem(added))
    draft.options.value = { libraryIds: [3], shelfLayout: 'two-columns', syncShelves: false }
    expect(draft.librariesChanged.value).toBe(true)

    await draft.save()

    expect(mocks.saveLibraryScope).toHaveBeenCalledWith([3])
    expect(mocks.saveShelfSettings).toHaveBeenCalledWith(null, 'two-columns', false)
    expect(mocks.saveWidgets).not.toHaveBeenCalled()
  })
})
