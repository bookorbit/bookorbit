import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, shallowMount, type VueWrapper } from '@vue/test-utils'
import { ref, type Ref } from 'vue'
import type { Collection, Library, SmartScope } from '@bookorbit/types'

import DashboardView from './DashboardView.vue'
import DashboardBoard from '@/features/dashboard/components/DashboardBoard.vue'
import DashboardWelcome from '@/features/dashboard/components/DashboardWelcome.vue'

const mocks = vi.hoisted(() => ({
  user: null as unknown as Ref<{ username: string; name: string; settings: Record<string, unknown> }>,
  libraries: null as unknown as Ref<Library[]>,
  librariesLoading: null as unknown as Ref<boolean>,
  librariesLoaded: null as unknown as Ref<boolean>,
  librariesError: null as unknown as Ref<string | null>,
  fetchLibraries: vi.fn<() => Promise<void>>(),
  smartScopes: null as unknown as Ref<SmartScope[]>,
  smartScopesLoaded: null as unknown as Ref<boolean>,
  fetchSmartScopes: vi.fn<() => Promise<void>>(),
  scrollers: null as unknown as Ref<never[]>,
  collections: null as unknown as Ref<Collection[]>,
  collectionsLoaded: null as unknown as Ref<boolean>,
  fetchCollections: vi.fn<() => Promise<void>>(),
  reconcileListShelves: vi.fn<(type: string, lists: { id: number }[]) => void>(),
  maybeStartTour: vi.fn<() => void>(),
}))

vi.mock('@/features/auth/composables/useAuth', () => ({
  useAuth: () => ({ user: mocks.user }),
}))

vi.mock('@/features/auth/composables/usePermissions', () => ({
  usePermissions: () => ({ hasPermission: () => true }),
}))

vi.mock('@/features/library/composables/useLibraries', () => ({
  useLibraries: () => ({
    libraries: mocks.libraries,
    loading: mocks.librariesLoading,
    loaded: mocks.librariesLoaded,
    error: mocks.librariesError,
    fetchLibraries: mocks.fetchLibraries,
  }),
}))

vi.mock('@/features/smart-scope/composables/useSmartScopes', () => ({
  useSmartScopes: () => ({
    smartScopes: mocks.smartScopes,
    loaded: mocks.smartScopesLoaded,
    fetchSmartScopes: mocks.fetchSmartScopes,
  }),
}))

vi.mock('@/features/collection/composables/useCollections', () => ({
  useCollections: () => ({ collections: mocks.collections, loaded: mocks.collectionsLoaded, fetchCollections: mocks.fetchCollections }),
}))

vi.mock('@/features/dashboard/composables/useDashboardConfig', () => ({
  useDashboardConfig: () => ({
    scrollers: mocks.scrollers,
    reconcileListShelves: mocks.reconcileListShelves,
  }),
}))

vi.mock('@/features/onboarding/composables/useOnboardingTour', () => ({
  useOnboardingTour: () => ({ maybeStartTour: mocks.maybeStartTour }),
}))

async function mountView(returningFromPdf = false): Promise<VueWrapper> {
  // The greeting row renders its slots, so the customize control inside it is reachable.
  const wrapper = shallowMount(DashboardView, { props: { returningFromPdf }, global: { stubs: { PageTitleRow: false } } })
  await flushPromises()
  return wrapper
}

describe('DashboardView library loading states', () => {
  let wrapper: VueWrapper | null = null

  beforeEach(() => {
    vi.useFakeTimers()
    mocks.user = ref({ username: 'reader', name: 'Test Reader', settings: {} })
    mocks.libraries = ref([])
    mocks.librariesLoading = ref(false)
    mocks.librariesLoaded = ref(false)
    mocks.librariesError = ref(null)
    mocks.smartScopes = ref([])
    mocks.smartScopesLoaded = ref(false)
    mocks.scrollers = ref([])
    mocks.fetchLibraries.mockReset().mockResolvedValue()
    mocks.fetchSmartScopes.mockReset().mockResolvedValue()
    mocks.collections = ref([])
    mocks.collectionsLoaded = ref(false)
    mocks.fetchCollections.mockReset().mockResolvedValue()
    mocks.reconcileListShelves.mockReset()
    mocks.maybeStartTour.mockReset()
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
    vi.clearAllTimers()
    vi.useRealTimers()
  })

  it('returns directly from the PDF without replaying the entrance or onboarding tour', async () => {
    mocks.librariesLoaded.value = true
    mocks.libraries.value = [{ id: 1 } as Library]
    wrapper = await mountView(true)
    expect(wrapper.getComponent(DashboardBoard).props('skipArrival')).toBe(true)
    expect(wrapper.find('.animate-fade-up').exists()).toBe(false)
    await vi.advanceTimersByTimeAsync(600)
    expect(mocks.maybeStartTour).not.toHaveBeenCalled()
  })

  it('cancels a pending tour when leaving the dashboard', async () => {
    wrapper = await mountView()
    wrapper.unmount()
    wrapper = null
    await vi.advanceTimersByTimeAsync(600)
    expect(mocks.maybeStartTour).not.toHaveBeenCalled()
  })

  it('shows a loading status until the first library request completes', async () => {
    wrapper = await mountView()

    expect(wrapper.get('[role="status"]').text()).toContain('Loading')
    expect(wrapper.findComponent(DashboardWelcome).exists()).toBe(false)
    expect(wrapper.findComponent(DashboardBoard).exists()).toBe(false)
  })

  it('shows a retryable error instead of the empty-library welcome when the initial load fails', async () => {
    mocks.librariesError.value = 'HTTP 503'
    wrapper = await mountView()
    mocks.fetchLibraries.mockClear()

    const alert = wrapper.get('[role="alert"]')
    expect(alert.text()).toContain('Unable to load your libraries')
    expect(alert.text()).toContain('Your library data has not been removed')
    expect(wrapper.findComponent(DashboardWelcome).exists()).toBe(false)
    expect(wrapper.findComponent(DashboardBoard).exists()).toBe(false)

    await alert.get('button').trigger('click')

    expect(mocks.fetchLibraries).toHaveBeenCalledTimes(1)
  })

  it('renders the empty-library welcome only after a successful empty response', async () => {
    mocks.librariesLoaded.value = true
    wrapper = await mountView()

    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(wrapper.find('[role="status"]').exists()).toBe(false)
    expect(wrapper.getComponent(DashboardWelcome).props('canCreate')).toBe(true)
    expect(wrapper.findComponent(DashboardBoard).exists()).toBe(false)
  })

  it('renders dashboard content when libraries have loaded', async () => {
    mocks.libraries.value = [{ id: 7 } as Library]
    mocks.librariesLoaded.value = true
    wrapper = await mountView()

    expect(wrapper.findComponent(DashboardWelcome).exists()).toBe(false)
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(wrapper.findComponent(DashboardBoard).exists()).toBe(true)
  })

  it('keeps dashboard content visible when a background refresh fails', async () => {
    mocks.libraries.value = [{ id: 7 } as Library]
    mocks.librariesLoaded.value = true
    mocks.librariesError.value = 'HTTP 504'
    wrapper = await mountView()

    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(wrapper.findComponent(DashboardBoard).exists()).toBe(true)
  })

  it('offers a labelled customize control beside the greeting, away while the page is arranged', async () => {
    mocks.libraries.value = [{ id: 7 } as Library]
    mocks.librariesLoaded.value = true
    wrapper = await mountView()
    const customizeButton = () => wrapper!.findAll('button').find((button) => button.attributes('aria-label') === 'Customize dashboard')

    // Named for assistive tech at every width, since the visible label is hidden below sm.
    expect(customizeButton()?.text()).toBe('Customize dashboard')
    await customizeButton()?.trigger('click')

    expect(wrapper.getComponent(DashboardBoard).props('arranging')).toBe(true)
    expect(customizeButton()).toBeUndefined()

    await wrapper.getComponent(DashboardBoard).vm.$emit('update:arranging', false)
    await flushPromises()
    expect(customizeButton()).toBeDefined()
  })

  it('starts the cards over when the dashboard follows other libraries', async () => {
    mocks.libraries.value = [{ id: 7 } as Library]
    mocks.librariesLoaded.value = true
    wrapper = await mountView()
    const before = wrapper.getComponent(DashboardBoard).vm

    before.$emit('restart')
    await flushPromises()

    expect(wrapper.getComponent(DashboardBoard).vm).not.toBe(before)
  })

  it('brings the shelves in line with each kind of list, once that list has loaded', async () => {
    wrapper = await mountView()
    expect(mocks.fetchCollections).toHaveBeenCalled()
    expect(mocks.reconcileListShelves).not.toHaveBeenCalled()

    mocks.collections.value = [{ id: 6, name: 'Summer 2026' } as Collection]
    mocks.collectionsLoaded.value = true
    await flushPromises()
    expect(mocks.reconcileListShelves.mock.calls).toEqual([['collection', [{ id: 6, name: 'Summer 2026' }]]])

    mocks.smartScopesLoaded.value = true
    await flushPromises()
    expect(mocks.reconcileListShelves).toHaveBeenLastCalledWith('smart-scope', [])
  })

  it('moves from the error state to dashboard content after a successful retry', async () => {
    mocks.librariesError.value = 'Network request failed'
    wrapper = await mountView()
    mocks.fetchLibraries.mockImplementationOnce(async () => {
      mocks.librariesLoading.value = true
      mocks.librariesError.value = null
      mocks.libraries.value = [{ id: 7 } as Library]
      mocks.librariesLoaded.value = true
      mocks.librariesLoading.value = false
    })

    await wrapper.get('[role="alert"] button').trigger('click')
    await flushPromises()

    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(wrapper.findComponent(DashboardBoard).exists()).toBe(true)
  })
})
