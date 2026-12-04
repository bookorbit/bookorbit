import { flushPromises, mount } from '@vue/test-utils'
import { computed, ref } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StoryGuideStatus } from '@bookorbit/types'

import type { StoryGuideAction } from '../lib/story-guide-presentation'
import { storyGuidePresentation } from '../lib/story-guide-presentation'

const state = vi.hoisted(() => ({
  status: null as unknown as import('vue').Ref<StoryGuideStatus | null>,
  answered: null as unknown as import('vue').Ref<boolean>,
  pending: null as unknown as import('vue').Ref<StoryGuideAction | null>,
  perform: vi.fn<(action: StoryGuideAction) => Promise<void>>(),
  reload: vi.fn<() => Promise<void>>(),
  push: vi.fn<(to: unknown) => void>(),
  toastSuccess: vi.fn<(message: string) => void>(),
}))

vi.mock('../composables/useStoryGuideStatus', () => ({
  useStoryGuideStatus: () => ({
    status: state.status,
    answered: state.answered,
    pending: state.pending,
    presentation: computed(() => storyGuidePresentation({ status: state.status.value, managesSettings: true })),
    perform: state.perform,
    reload: state.reload,
  }),
}))

vi.mock('vue-router', () => ({ useRouter: () => ({ push: state.push }) }))
vi.mock('vue-sonner', () => ({ toast: { success: state.toastSuccess, error: vi.fn<(message: string) => void>() } }))

import StoryGuideBuildDialog from './StoryGuideBuildDialog.vue'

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

function mountDialog(opener: HTMLElement | null = null, title: string | null = 'Dune') {
  return mount(StoryGuideBuildDialog, {
    props: { request: { bookId: 7, title, opener } },
    attachTo: document.body,
    global: { stubs: { RouterLink: { props: ['to'], emits: ['click'], template: '<a :data-to="to.name" @click="$emit(\'click\')"><slot /></a>' } } },
  })
}

function dialog(): HTMLElement {
  const element = document.body.querySelector<HTMLElement>('[data-testid="story-guide-build-dialog"]')
  if (!element) throw new Error('No dialog')
  return element
}

function button(choice: string): HTMLButtonElement | null {
  return dialog().querySelector<HTMLButtonElement>(`[data-choice="${choice}"]`)
}

function text(testid: string): string | undefined {
  return dialog().querySelector(`[data-testid="${testid}"]`)?.textContent?.trim()
}

beforeEach(() => {
  state.status = ref(null)
  state.answered = ref(false)
  state.pending = ref(null)
  state.perform.mockReset().mockResolvedValue()
  state.reload.mockReset().mockResolvedValue()
  state.push.mockReset()
  state.toastSuccess.mockReset()
})

afterEach(() => {
  document.body.innerHTML = ''
})

describe('StoryGuideBuildDialog', () => {
  it('names the book and checks it before offering to build', async () => {
    mountDialog()
    await flushPromises()

    expect(text('story-guide-build-book')).toBe('Dune')
    expect(text('story-guide-build-message')).toBe('Checking this book')
    expect(button('build')?.disabled).toBe(true)
    expect(document.activeElement).toBe(button('cancel'))
  })

  it('falls back to Untitled for a book without a title', async () => {
    mountDialog(null, '  ')
    await flushPromises()
    expect(text('story-guide-build-book')).toBe('Untitled')
  })

  it('shows the estimate, builds, and closes once the build is queued', async () => {
    state.answered.value = true
    state.status.value = status()
    state.perform.mockImplementation(async () => {
      state.status.value = status({ job: { kind: 'build', state: 'queued', position: 1 } })
    })
    const wrapper = mountDialog()
    await flushPromises()

    expect(text('story-guide-build-detail')).toBe('About 6 minutes and $0.10.')
    button('build')!.click()
    await flushPromises()

    expect(state.perform).toHaveBeenCalledWith('build')
    expect(state.toastSuccess).toHaveBeenCalledWith('Story guide queued for Dune.')
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it("offers another copy's guide first, and still builds one when asked to", async () => {
    const offer = {
      source: { bookId: 9, fileId: 1, format: 'epub', title: 'Dune' },
      located: 0.94,
      gap: true,
      missing: ['Chapter 4'],
      skipped: false,
    }
    state.answered.value = true
    state.status.value = status({ offer })
    const wrapper = mountDialog()
    await flushPromises()
    expect(text('story-guide-build-message')).toContain("This copy doesn't have “Chapter 4”")
    expect(button('build')).toBeNull()
    button('build-instead')!.click()
    await flushPromises()
    expect(text('story-guide-build-detail')).toBe('About 6 minutes and $0.10.')
    expect(button('build')?.disabled).toBe(false)
    expect(state.perform).not.toHaveBeenCalled()
    wrapper.unmount()

    state.perform.mockImplementation(async () => {
      state.status.value = status({ guide: { builtAt: '2026-11-09T12:00:00.000Z', coverage: 1, format: 1, outdated: false, modelsChanged: false } })
    })
    const again = mountDialog()
    await flushPromises()
    button('use-offer')!.click()
    await flushPromises()
    expect(state.perform).toHaveBeenCalledWith('useOffer')
    expect(state.toastSuccess).toHaveBeenCalledWith('Dune has a story guide now.')
    expect(again.emitted('close')).toHaveLength(1)
  })

  it('stays open and says why when the build is refused once the book is read', async () => {
    state.answered.value = true
    state.status.value = status()
    state.perform.mockImplementation(async () => {
      state.status.value = status({ build: { allowed: false, reason: 'too-short' }, estimate: undefined })
    })
    const wrapper = mountDialog()
    await flushPromises()

    button('build')!.click()
    await flushPromises()

    expect(wrapper.emitted('close')).toBeUndefined()
    expect(dialog().textContent).toContain("Can't build a story guide")
    expect(button('build')).toBeNull()
    expect(button('cancel')?.textContent?.trim()).toBe('Close')
  })

  it('sends admins to the AI settings when that is where a refusal is fixed, closing on the way', async () => {
    state.answered.value = true
    state.status.value = status({ build: { allowed: false, reason: 'off' }, estimate: undefined })
    const wrapper = mountDialog()
    await flushPromises()

    const link = dialog().querySelector<HTMLAnchorElement>('[data-testid="story-guide-build-settings"] a')
    expect(link?.dataset.to).toBe('settings-admin-ai')
    link!.click()

    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it.each([
    ['a build is under way', status({ job: { kind: 'build', state: 'running', phase: 'lines', done: 3, total: 30 } })],
    ['the book already has a guide', status({ guide: GUIDE })],
  ])('opens the book page when %s', async (_label, value) => {
    state.answered.value = true
    state.status.value = value
    const wrapper = mountDialog()
    await flushPromises()

    expect(button('build')).toBeNull()
    button('open-book')!.click()

    expect(state.push).toHaveBeenCalledWith({ name: 'book-detail', params: { bookId: 7 } })
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('offers to ask again when the status could not be read', async () => {
    state.answered.value = true
    mountDialog()
    await flushPromises()

    expect(text('story-guide-build-message')).toBe("Couldn't load the story guide.")
    button('retry')!.click()

    expect(state.reload).toHaveBeenCalledOnce()
  })

  it('closes from Cancel, but not while the build request is on its way', async () => {
    state.answered.value = true
    state.status.value = status()
    const wrapper = mountDialog()
    await flushPromises()

    state.pending.value = 'build'
    await flushPromises()
    button('cancel')!.click()
    expect(wrapper.emitted('close')).toBeUndefined()

    state.pending.value = null
    await flushPromises()
    button('cancel')!.click()
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('hands focus back to the menu that asked when it goes', async () => {
    const opener = document.createElement('button')
    document.body.appendChild(opener)
    const wrapper = mountDialog(opener)
    await flushPromises()

    wrapper.unmount()
    await flushPromises()

    expect(document.activeElement).toBe(opener)
  })
})
