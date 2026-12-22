import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const coverSearchPreferenceMock = await vi.hoisted(async () => {
  const { ref } = await import('vue')
  return {
    defaultProvider: ref<'duckduckgo' | 'itunes' | 'all'>('duckduckgo'),
    isLoading: ref(false),
    isSaving: ref(false),
    load: vi.fn<() => Promise<boolean>>(),
    update: vi.fn<(provider: string) => Promise<boolean>>(),
  }
})

vi.mock('@/features/book/composables/useCoverSearchPreferences', () => ({
  useCoverSearchPreferences: () => coverSearchPreferenceMock,
}))

const demoState = vi.hoisted(() => ({ publicDemo: false }))
vi.mock('@/composables/usePublicDemo', async () => {
  const { computed } = await import('vue')
  return { usePublicDemo: () => ({ publicDemo: computed(() => demoState.publicDemo) }) }
})

import AppearanceBookCoverSettings from '../AppearanceBookCoverSettings.vue'
import { useDisplaySettings } from '@/composables/useDisplaySettings'

const { showSpineOnComics, bookDetailCoverTint } = useDisplaySettings()

const ToggleSwitchStub = {
  name: 'ToggleSwitch',
  props: ['modelValue'],
  emits: ['update:modelValue'],
  template: '<button data-testid="toggle" :data-on="modelValue" @click="$emit(\'update:modelValue\', !modelValue)" />',
}

function mountSettings() {
  return mount(AppearanceBookCoverSettings, {
    global: {
      stubs: { ToggleSwitch: ToggleSwitchStub },
    },
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  coverSearchPreferenceMock.defaultProvider.value = 'duckduckgo'
  coverSearchPreferenceMock.isLoading.value = false
  coverSearchPreferenceMock.isSaving.value = false
  coverSearchPreferenceMock.load.mockResolvedValue(true)
  coverSearchPreferenceMock.update.mockResolvedValue(true)
})

afterEach(() => {
  demoState.publicDemo = false
  showSpineOnComics.value = false
  bookDetailCoverTint.value = 'off'
})

describe('AppearanceBookCoverSettings', () => {
  it('loads and saves the default cover search provider', async () => {
    const wrapper = mountSettings()

    expect(coverSearchPreferenceMock.load).toHaveBeenCalledOnce()

    await wrapper.find('#default-cover-search-provider').setValue('itunes')

    expect(coverSearchPreferenceMock.update).toHaveBeenCalledWith('itunes')
  })

  it('neither shows nor loads the cover search provider for a public demo visitor', () => {
    demoState.publicDemo = true
    const wrapper = mountSettings()

    expect(wrapper.find('#default-cover-search-provider').exists()).toBe(false)
    expect(coverSearchPreferenceMock.load).not.toHaveBeenCalled()
  })

  it('reflects and toggles showSpineOnComics from the dedicated switch', async () => {
    const wrapper = mountSettings()

    const row = wrapper.findAll('.flex.items-center.justify-between').find((r) => r.text().includes('Show spine on comics'))
    expect(row).toBeTruthy()

    const toggle = row!.find('[data-testid="toggle"]')
    expect(toggle.attributes('data-on')).toBe('false')

    await toggle.trigger('click')
    expect(showSpineOnComics.value).toBe(true)
  })

  it('selects a book detail cover tint mode', async () => {
    const wrapper = mountSettings()

    const section = wrapper.findAll('div').find((d) => d.text().startsWith('Book details cover tint'))
    const buttons = section!.findAll('button')
    expect(buttons.map((b) => b.text())).toEqual([
      'OffPlain card background',
      "One colourThe cover's dominant colour only",
      "Two coloursAdds the cover's accent colour when it has a distinct one",
    ])

    await buttons[2]!.trigger('click')
    expect(bookDetailCoverTint.value).toBe('duotone')

    await buttons[0]!.trigger('click')
    expect(bookDetailCoverTint.value).toBe('off')
  })
})
