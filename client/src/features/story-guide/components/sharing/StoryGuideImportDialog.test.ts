import { computed, ref, shallowRef } from 'vue'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StoryGuideFacts, StoryGuideImport } from '@bookorbit/types'

import type { StoryGuideImportBusy, StoryGuideImportFlow, StoryGuideImportStep } from '../../composables/useStoryGuideImport'
import { storyGuideImportAnswer, type StoryGuideImportOutcome } from '../../lib/story-guide-import-view'
import StoryGuideImportDialog from './StoryGuideImportDialog.vue'

const CURRENT: StoryGuideFacts = {
  builtAt: '2026-08-14T12:00:00.000Z',
  models: ['gemini-2.5-flash'],
  people: 21,
  places: 18,
  terms: 9,
  ties: 14,
  summaries: 14,
  fixes: 6,
}
const IMPORTED: StoryGuideFacts = { ...CURRENT, builtAt: '2026-11-28T12:00:00.000Z', models: ['gpt-6.1-terra'], people: 29, fixes: 3 }
const ITEM: StoryGuideImport = {
  id: 4,
  fileName: 'Emma.storyguide',
  status: 'choose',
  createdAt: '2026-12-02T10:00:00.000Z',
  source: { title: 'Emma', authors: ['Jane Austen'] },
  book: { bookId: 7, fileId: 70, title: 'Emma' },
  guide: IMPORTED,
  fit: { located: 1, gap: false, missing: [] },
}
const PEOPLE = [
  { name: 'Emma', current: 'Rich and clever.', imported: 'Handsome, clever and rich, and sure of her matchmaking.' },
  { name: 'Mr. Knightley', current: 'A neighbour.', imported: 'The one neighbour who tells her when she is wrong.' },
]

function flowAt(step: StoryGuideImportStep, item: StoryGuideImport | null = null, outcome: StoryGuideImportOutcome | null = null) {
  const actions = {
    start: vi.fn<StoryGuideImportFlow['start']>(),
    resume: vi.fn<StoryGuideImportFlow['resume']>(),
    choose: vi.fn<StoryGuideImportFlow['choose']>(),
    decide: vi.fn<StoryGuideImportFlow['decide']>(),
    tryAgain: vi.fn<StoryGuideImportFlow['tryAgain']>(),
    tryThere: vi.fn<StoryGuideImportFlow['tryThere']>(),
    keepForLater: vi.fn<StoryGuideImportFlow['keepForLater']>(),
    cancel: vi.fn<StoryGuideImportFlow['cancel']>(),
    another: vi.fn<StoryGuideImportFlow['another']>(),
    close: vi.fn<StoryGuideImportFlow['close']>(),
  }
  const flow: StoryGuideImportFlow = {
    open: ref(true),
    step: ref(step),
    item: shallowRef(item),
    file: shallowRef({ name: 'Emma.storyguide', size: 104 * 1024 }),
    answer: computed(() => (outcome ? storyGuideImportAnswer(outcome) : null)),
    error: ref<string | null>(null),
    busy: ref<StoryGuideImportBusy | null>(null),
    ...actions,
  }
  return { flow, actions }
}

async function show(flow: StoryGuideImportFlow) {
  const wrapper = mount(StoryGuideImportDialog, { props: { flow, bookTitle: 'Emma (Annotated)' }, attachTo: document.body })
  await flushPromises()
  return wrapper
}

const dialog = () => document.body.querySelector<HTMLElement>('[data-testid="story-guide-dialog"]')!
const button = (label: string) => [...dialog().querySelectorAll('button')].find((element) => element.textContent?.trim() === label)!

describe('StoryGuideImportDialog', () => {
  enableAutoUnmount(afterEach)

  beforeEach(() => {
    document.body.innerHTML = ''
  })

  it('takes a file that is chosen or dropped, and says whom to trust', async () => {
    const { flow, actions } = flowAt('file')
    await show(flow)
    expect(dialog().textContent).toContain('Import from people you trust')
    const drop = dialog().querySelector('[data-testid="story-guide-import-dropzone"]')!
    const file = new File(['x'], 'Emma.storyguide')
    const event = new Event('drop', { bubbles: true, cancelable: true })
    Object.assign(event, { dataTransfer: { files: [file] } })
    drop.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
    expect(actions.choose).toHaveBeenCalledExactlyOnceWith(file)
    flow.error.value = "Couldn't send the file."
    await flushPromises()
    expect(dialog().querySelector('[role="alert"]')?.textContent).toBe("Couldn't send the file.")
  })

  it('says how far it is, and can be taken back', async () => {
    const { flow, actions } = flowAt('sending')
    await show(flow)
    const status = () => [...dialog().querySelectorAll('[role="status"] li')].map((item) => item.textContent?.trim())
    expect(status()).toEqual(['Sending the file104 kB', 'Comparing it with this book'])
    flow.item.value = { ...ITEM, status: 'checking' }
    flow.step.value = 'checking'
    await flushPromises()
    expect(status()[0]).toBe('File read104 kB')
    button('Cancel').click()
    expect(actions.cancel).toHaveBeenCalledOnce()
  })

  it('compares two guides fact by fact and person by person', async () => {
    const compare = { current: CURRENT, currentLocated: 1, tag: 'a', people: PEOPLE }
    const { flow, actions } = flowAt('choose', { ...ITEM, compare })
    await show(flow)
    expect(dialog().textContent).toContain('Emma already has one')
    const people = dialog().querySelector('[data-row="people"]')!
    expect([...people.children].map((cell) => cell.textContent?.trim())).toEqual(['People', '21', '29+8'])
    expect([...dialog().querySelectorAll('thead th')].map((cell) => cell.textContent)).toEqual(['In use now', 'Imported'])
    expect(dialog().textContent).toContain('Rich and clever.')
    button('Mr. Knightley').click()
    await flushPromises()
    expect(button('Mr. Knightley').getAttribute('aria-pressed')).toBe('true')
    expect(dialog().textContent).toContain('The one neighbour who tells her when she is wrong.')
    expect(dialog().textContent).not.toContain('Rich and clever.')
    expect(dialog().textContent).toContain('The guide in use is kept for 30 days')
    button('Use the imported one').click()
    button('Keep the current one').click()
    expect(actions.decide.mock.calls).toEqual([[true], [false]])
    button('Decide later').click()
    expect(actions.close).toHaveBeenCalledOnce()
    flow.busy.value = 'use'
    await flushPromises()
    expect(button('Keep the current one').disabled).toBe(true)
  })

  it('names no one to somebody who has not started, and says when the guide in use changed', async () => {
    const compare = { current: CURRENT, currentLocated: 1, tag: 'a', people: [] }
    const { flow } = flowAt('choose', { ...ITEM, compare, moved: true })
    await show(flow)
    expect(dialog().textContent).toContain("Once you've read some of the book")
    expect(dialog().querySelector('[role="status"]')?.textContent).toContain('The guide in use changed in the meantime.')
  })

  it('shows which chapters a copy does not have', async () => {
    const chapters = [true, true, false].map((here) => ({ share: 1 / 3, here }))
    const { flow, actions } = flowAt('choose', { ...ITEM, fit: { located: 0.7, gap: true, missing: ['The End'], chapters } })
    await show(flow)
    const strip = dialog().querySelector('[role="img"]')!
    expect(strip.getAttribute('aria-label')).toBe('2 of 3 chapters are in this copy')
    expect(strip.children).toHaveLength(3)
    expect(dialog().textContent).toContain("This copy doesn't have “The End”")
    button("Don't import").click()
    button('Use it').click()
    expect(actions.decide.mock.calls).toEqual([[false], [true]])
  })

  it('shows no strip for a text that only differs a little', async () => {
    const { flow } = flowAt('choose', { ...ITEM, fit: { located: 0.91, gap: false, missing: [] } })
    await show(flow)
    expect(dialog().querySelector('[role="img"]')).toBeNull()
    expect(dialog().textContent).toContain('The text differs a little')
  })

  it('answers for a guide that cannot be used, with what can be done about it', async () => {
    const suggestion = { bookId: 9, fileId: 90, title: 'Persuasion' }
    const refused = { ...ITEM, status: 'refused' as const, reason: 'no-match' as const, suggestion }
    const there = flowAt('answer', refused, refused)
    const wrapper = await show(there.flow)
    expect(dialog().querySelector('[role="status"]')?.textContent).toContain('It was made for Emma by Jane Austen. That book is in your library.')
    button('Import it there').click()
    expect(there.actions.tryThere).toHaveBeenCalledOnce()
    button('Choose another file').click()
    expect(there.actions.another).toHaveBeenCalledOnce()
    wrapper.unmount()
    const again = flowAt('answer', ITEM, { status: 'refused', reason: 'building' })
    await show(again.flow)
    button('Try again').click()
    expect(again.actions.tryAgain).toHaveBeenCalledOnce()
    expect(again.actions.tryThere).not.toHaveBeenCalled()
  })
})
