import { mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import type { AnnotationHubOverview } from '@bookorbit/types'
import { setI18nLocale } from '@/i18n'
import AnnotationsHubView from '../AnnotationsHubView.vue'

const state = vi.hoisted(() => ({
  hub: null as unknown as Record<string, unknown>,
  run: null as unknown as { running: { value: boolean }; finished: { value: number }; reviewAsked: { value: number } },
  demo: null as unknown as { value: boolean },
}))
vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn<() => void>() }), RouterLink: { template: '<a><slot /></a>' } }))
vi.mock('../../composables/useAnnotationsHub', () => ({ useAnnotationsHub: () => state.hub }))
vi.mock('../../composables/useAnnotationsUrlSync', () => ({ useAnnotationsUrlSync: vi.fn<() => void>() }))
vi.mock('../../composables/useAnnotationImportRun', () => ({ useAnnotationImportRun: () => state.run }))
vi.mock('@/features/auth/composables/usePermissions', () => ({ usePermissions: () => ({ isDemoRestrictedAccount: state.demo }) }))

const refresh = vi.fn<() => Promise<void>>()
const resetAllFilters = vi.fn<() => void>()
let wrapper: VueWrapper | null = null

function makeHub(filtered: boolean) {
  return {
    items: ref([]),
    total: ref(0),
    loading: ref(false),
    loadingMore: ref(false),
    hasMore: ref(false),
    error: ref(null),
    status: ref('trashed'),
    search: ref(''),
    colors: ref([]),
    styleFilter: ref('all'),
    originFilter: ref('all'),
    bookFilter: ref('all'),
    selectedBookLabel: ref(null),
    dateFrom: ref(''),
    dateTo: ref(''),
    notesOnly: ref(false),
    needsReviewOnly: ref(false),
    view: ref('newest'),
    hasActiveFilters: ref(filtered),
    selectedIds: ref(new Set()),
    overview: ref({ withNotes: 0, needsReview: 0 } as AnnotationHubOverview),
    refresh,
    resetAllFilters,
  }
}

function mountHub(options: { empty?: boolean } = {}) {
  const hub = makeHub(!options.empty)
  if (options.empty) hub.status.value = 'active'
  state.hub = hub
  wrapper = mount(AnnotationsHubView, {
    global: {
      stubs: {
        PageTitleRow: true,
        HubSideRail: true,
        ConfirmDialog: true,
        ImportHighlightsDialog: { name: 'ImportHighlightsDialog', template: '<div data-testid="import-dialog" />' },
      },
    },
  })
  return { view: wrapper, hub }
}

const importButtons = (view: VueWrapper) =>
  view.findAll('button').filter((item) => item.attributes('aria-label') === 'Import highlights' || item.text() === 'Import highlights')

describe('AnnotationsHubView import', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    await setI18nLocale('en')
    state.run = { running: ref(false), finished: ref(0), reviewAsked: ref(0) }
    state.demo = ref(false)
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
  })

  it.each([{ empty: false }, { empty: true }])('opens the import from the page (empty: $empty)', async (options) => {
    const { view } = mountHub(options)
    expect(view.find('[data-testid="import-dialog"]').exists()).toBe(false)

    await importButtons(view)[0]!.trigger('click')
    expect(view.find('[data-testid="import-dialog"]').exists()).toBe(true)

    view.getComponent({ name: 'ImportHighlightsDialog' }).vm.$emit('close')
    await nextTick()
    expect(view.find('[data-testid="import-dialog"]').exists()).toBe(false)
  })

  it.each([{ empty: false }, { empty: true }])('waits for a running import and hides it from a demo account (empty: $empty)', async (options) => {
    const { view } = mountHub(options)
    state.run.running.value = true
    await nextTick()
    expect(importButtons(view)[0]!.attributes('disabled')).toBeDefined()

    state.demo.value = true
    await nextTick()
    expect(importButtons(view)).toEqual([])
  })

  it('reloads once an import ends, and shows only the imported highlights to review when asked', async () => {
    const { hub } = mountHub()
    expect(refresh).toHaveBeenCalledTimes(1)

    state.run.finished.value += 1
    await nextTick()
    expect(refresh).toHaveBeenCalledTimes(2)

    state.run.reviewAsked.value += 1
    await nextTick()
    expect(resetAllFilters).toHaveBeenCalledOnce()
    expect([hub.status.value, hub.originFilter.value, hub.needsReviewOnly.value]).toEqual(['active', 'import', true])
  })
})
