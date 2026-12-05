import { computed, ref, shallowRef } from 'vue'
import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StoryGuideImport, StoryGuideImportGroup } from '@bookorbit/types'

import type { StoryGuideImports, StoryGuideImportsAction, StoryGuideListedGroup } from '../composables/useStoryGuideImports'
import type { StoryGuideImportQueue } from '../composables/useStoryGuideImportQueue'
import type { StoryGuideUnsent } from '../composables/useStoryGuideUpload'
import type { PickedProblem } from '../lib/story-guide-picked-files'

type Actions = { [Key in 'load' | 'more' | 'decideAll' | 'removeAll' | 'remove' | 'moveTo' | 'putBack' | 'stop']: StoryGuideImports[Key] }
type Upload = StoryGuideImports['upload']

const state = vi.hoisted(() => ({ imports: null as unknown, queue: null as unknown }))
const toast = vi.hoisted(() => ({ success: vi.fn<(text: string) => void>(), error: vi.fn<(text: string) => void>() }))

vi.mock('vue-sonner', () => ({ toast }))
vi.mock('../composables/useStoryGuideImports', async (original) => ({ ...(await original<object>()), useStoryGuideImports: () => state.imports }))
vi.mock('../composables/useStoryGuideImportQueue', () => ({ useStoryGuideImportQueue: () => state.queue }))

import ImportedGuidesView from './ImportedGuidesView.vue'

const BOOK = { bookId: 7, fileId: 70, title: 'Emma', byline: 'Jane Austen', image: null }
const item = (id: number, overrides: Partial<StoryGuideImport> = {}): StoryGuideImport => ({
  id,
  fileName: `${id}.storyguide`,
  status: 'attached',
  createdAt: '2026-12-02T10:00:00.000Z',
  source: { title: 'Emma', authors: ['Jane Austen'] },
  book: BOOK,
  guide: null,
  ...overrides,
})
const WAITING = item(3, { status: 'waiting', book: null, source: { title: 'Persuasion', authors: [] } })
const REPLACED = item(5, { previous: { tag: 'old' } as StoryGuideImport['previous'] })

let actions: { [Key in keyof Actions]: ReturnType<typeof vi.fn<Actions[Key]>> }
let uploads: Record<'send' | 'sendRest' | 'dismiss', ReturnType<typeof vi.fn<() => void>>>
let queue: { start: ReturnType<typeof vi.fn<StoryGuideImportQueue['start']>> }
const acting = ref<StoryGuideImportsAction | null>(null)
const unsent = shallowRef<StoryGuideUnsent | null>(null)
const problems = shallowRef<PickedProblem[]>([])
const nothing = ref(false)
const failed = ref(false)
const loading = ref(false)
const progress = shallowRef<{ done: number; total: number; stoppable: boolean } | null>(null)

function given(
  rows: Partial<Record<StoryGuideListedGroup, StoryGuideImport[]>>,
  counts: Partial<Record<StoryGuideImportGroup, number>> = {},
  attached = 1,
) {
  const all = { choose: [], waiting: [], refused: [], done: [], ...rows }
  const counted = { checking: 0, ...Object.fromEntries(Object.entries(all).map(([group, items]) => [group, items.length])), ...counts }
  const groups = (Object.keys(all) as StoryGuideListedGroup[]).filter((group) => all[group].length > 0)
  state.imports = {
    upload: { sending: ref(false), reading: ref(false), unsent, problems, nothing, ...uploads } as unknown as Upload,
    list: shallowRef(failed.value ? null : { counts: counted, attached, runs: [], asOf: '2026-12-02T10:00:00.000Z' }),
    rows: shallowRef(all),
    counts: shallowRef(counted),
    groups: computed(() => groups),
    empty: computed(() => groups.length === 0 && progress.value === null),
    progress,
    loading,
    failed,
    acting,
    ...actions,
  }
}

function show() {
  return mount(ImportedGuidesView, {
    attachTo: document.body,
    global: {
      stubs: {
        RouterLink: { props: ['to'], template: '<a :href="`/book/${to.params.bookId}`"><slot /></a>' },
        ImportedGuidesQueue: true,
        ImportedGuideBookPicker: {
          props: ['item'],
          emits: ['choose', 'close'],
          template: '<button v-if="item" data-testid="pick" @click="$emit(\'choose\', { id: 9 })">{{ item.id }}</button>',
        },
      },
    },
  })
}

const id = (name: string) => `[data-testid="imported-guides-${name}"]`
const actOn = (wrapper: VueWrapper, at: number) => wrapper.findAll('[data-testid="imported-guide-action"]')[at]!.trigger('click')

async function answer(label: string) {
  await flushPromises()
  const button = [...document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button, [role="alertdialog"] button')].find(
    (element) => element.textContent?.trim() === label,
  )
  button!.click()
  await flushPromises()
}

describe('ImportedGuidesView', () => {
  enableAutoUnmount(afterEach)

  beforeEach(() => {
    document.body.innerHTML = ''
    toast.success.mockClear()
    toast.error.mockClear()
    for (const [flag, value] of [
      [acting, null],
      [unsent, null],
      [problems, []],
      [nothing, false],
      [failed, false],
      [loading, false],
      [progress, null],
    ] as const) {
      ;(flag as { value: unknown }).value = value
    }
    actions = {
      load: vi.fn<Actions['load']>(async () => {}),
      more: vi.fn<Actions['more']>(async () => {}),
      decideAll: vi.fn<Actions['decideAll']>(async () => ({ changed: 2 })),
      removeAll: vi.fn<Actions['removeAll']>(async () => ({ changed: 2 })),
      remove: vi.fn<Actions['remove']>(async () => {}),
      moveTo: vi.fn<Actions['moveTo']>(async () => null),
      putBack: vi.fn<Actions['putBack']>(async () => true),
      stop: vi.fn<Actions['stop']>(async () => {}),
    }
    uploads = { send: vi.fn<() => void>(), sendRest: vi.fn<() => void>(), dismiss: vi.fn<() => void>() }
    queue = { start: vi.fn<StoryGuideImportQueue['start']>(async () => {}) }
    state.queue = queue
  })

  it('lists what needs somebody first, with what can be done about it', () => {
    const compare = { current: { people: 1, ties: 1 }, currentLocated: 1, tag: 't', people: [] } as unknown as StoryGuideImport['compare']
    given({ choose: [item(1, { status: 'choose', compare }), item(2, { status: 'choose' })], waiting: [WAITING], done: [item(4)] }, { done: 30 })
    const wrapper = show()
    const headings = wrapper.findAll('h3').map((heading) => heading.text().replace(/\s+/g, ' '))
    expect(headings).toEqual(['Needs you 2', 'Waiting for the book 1', 'Done 30'])
    expect(wrapper.find(id('done')).text()).toContain('1 added')
    expect(wrapper.find(id('more-done')).text()).toBe('Show 29 more')
    const [first] = wrapper.findAll('[data-testid="imported-guide"]')
    expect(first!.find('a').attributes('href')).toBe('/book/7')
    // A choice is made or left open, not thrown away in passing.
    expect(first!.find('[data-testid="imported-guide-remove"]').exists()).toBe(false)
  })

  it('has nothing to say about a done group that added nothing, and no "all" for one choice', () => {
    given({ choose: [item(1, { status: 'choose' })], done: [item(4, { status: 'kept' })] }, {}, 0)
    const wrapper = show()
    expect(wrapper.find(id('done')).text()).not.toContain('added')
    expect(wrapper.find(id('use-all')).exists()).toBe(false)
  })

  it('goes through the choices from the first, or from the one that was clicked', async () => {
    given({ choose: [item(1, { status: 'choose' }), item(2, { status: 'choose' })] })
    const wrapper = show()
    await wrapper.find(id('choose-each')).trigger('click')
    await actOn(wrapper, 1)
    expect(queue.start.mock.calls).toEqual([[], [2]])
  })

  it('asks before one decision about all of them', async () => {
    given({ choose: [item(1, { status: 'choose' }), item(2, { status: 'choose' })] })
    const wrapper = show()
    await wrapper.find(id('use-all')).trigger('click')
    expect(actions.decideAll).not.toHaveBeenCalled()
    await answer('Use all imported')
    expect(actions.decideAll).toHaveBeenLastCalledWith(true)
    expect(toast.success).toHaveBeenLastCalledWith('Using 2 imported guides.')
    await wrapper.find(id('keep-all')).trigger('click')
    actions.decideAll.mockRejectedValueOnce(new Error('x'))
    await answer('Keep all current')
    expect(actions.decideAll).toHaveBeenLastCalledWith(false)
    expect(toast.error).toHaveBeenCalledOnce()
  })

  it('asks before waiting guides are thrown away, and clears the rest at once', async () => {
    given({ waiting: [WAITING], refused: [item(4, { status: 'refused', reason: 'damaged' })], done: [item(6)] })
    const wrapper = show()
    await wrapper.find(id('remove-waiting')).trigger('click')
    expect(actions.removeAll).not.toHaveBeenCalled()
    await answer('Remove all')
    await wrapper.find(id('remove-refused')).trigger('click')
    await wrapper.find(id('remove-done')).trigger('click')
    expect(actions.removeAll.mock.calls).toEqual([['waiting'], ['refused'], ['done']])
  })

  it('tries a waiting guide on the book that is picked for it', async () => {
    given({ waiting: [WAITING] })
    const wrapper = show()
    await actOn(wrapper, 0)
    await wrapper.find('[data-testid="pick"]').trigger('click')
    expect(actions.moveTo).toHaveBeenCalledExactlyOnceWith(WAITING, 9)
    expect(wrapper.find('[data-testid="pick"]').exists()).toBe(false)
  })

  it('puts the earlier guide back, and says when that was not possible', async () => {
    given({ done: [REPLACED] })
    const wrapper = show()
    await actOn(wrapper, 0)
    await flushPromises()
    expect(actions.putBack).toHaveBeenCalledExactlyOnceWith(REPLACED)
    expect(toast.success).toHaveBeenCalledExactlyOnceWith('The earlier guide for Emma is back')
    actions.putBack.mockResolvedValueOnce(false)
    await actOn(wrapper, 0)
    await flushPromises()
    expect(toast.error).toHaveBeenCalledExactlyOnceWith("The earlier guide for Emma can't be put back now.")
  })

  it('tries a failed one again on the same file, and removes a single one', async () => {
    const broken = item(4, { status: 'refused', reason: 'failed' })
    given({ refused: [broken] })
    const wrapper = show()
    await actOn(wrapper, 0)
    await flushPromises()
    expect(actions.moveTo).toHaveBeenCalledExactlyOnceWith(broken, 7, 70)
    await wrapper.find('[data-testid="imported-guide-remove"]').trigger('click')
    expect(actions.remove).toHaveBeenCalledExactlyOnceWith(broken)
  })

  it('shows how far it is, and what stayed here', async () => {
    progress.value = { done: 12, total: 34, stoppable: true }
    unsent.value = { reason: 'connection', guides: [{ name: 'a', read: async () => new Blob([]) }] }
    problems.value = [{ kind: 'zip-damaged', name: 'cut.zip' }]
    given({})
    const wrapper = show()
    expect(wrapper.text()).toContain('Checking 12 of 34')
    expect(wrapper.find('[role="progressbar"]').attributes('aria-valuenow')).toBe('12')
    expect(wrapper.find(id('unsent')).text()).toContain("1 file wasn't sentThe server couldn't be reached.")
    expect(wrapper.find(id('problems')).text()).toContain("cut.zip couldn't be opened. It may be damaged.")
    await wrapper.find(id('send-again')).trigger('click')
    expect(uploads.sendRest).toHaveBeenCalledOnce()
    const stop = wrapper.findAll('button').find((button) => button.text() === 'Stop')!
    await stop.trigger('click')
    expect(actions.stop).toHaveBeenCalledOnce()
  })

  it('sends what is chosen, and lets the same files be chosen again', async () => {
    given({})
    const wrapper = show()
    expect(wrapper.find(id('empty')).text()).toContain('Nothing imported yet')
    const input = wrapper.find<HTMLInputElement>(id('input'))
    const files = [new File(['x'], 'a.storyguide')]
    Object.defineProperty(input.element, 'files', { value: files, configurable: true })
    await input.trigger('change')
    expect(uploads.send).toHaveBeenCalledExactlyOnceWith(files)
    expect(input.element.value).toBe('')
  })

  it('can be tried again when the list could not be read', async () => {
    failed.value = true
    given({})
    const wrapper = show()
    await wrapper.find(`${id('failed')} button`).trigger('click')
    expect(actions.load).toHaveBeenCalledOnce()
  })
})
