import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { ref } from 'vue'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { GroupRule, Rule } from '@bookorbit/types'
import FilterPanel from '../sort-filter/FilterPanel.vue'

vi.mock('@/features/book/composables/useActiveCustomFields', () => ({
  useActiveCustomFields: () => ({ fields: ref([]) }),
  activeCustomFieldLabel: () => null,
}))

vi.mock('@/features/library/composables/useLibraries', () => ({
  useLibraries: () => ({ libraries: ref([]), loading: ref(false), fetchLibraries: vi.fn<() => Promise<void>>() }),
}))

vi.mock('@/features/collection/composables/useCollections', () => ({
  useCollections: () => ({ collections: ref([]), fetchCollections: vi.fn<() => Promise<void>>() }),
}))

vi.mock('@/lib/api', () => ({
  api: vi.fn<() => Promise<Response>>(async () => new Response('[]', { status: 200 })),
}))

const cawpileEnabled = ref(false)

vi.mock('@/features/book/composables/useCawpileSetting', () => ({
  useCawpileSetting: () => ({ enabled: cawpileEnabled }),
}))

const dune: Rule = { type: 'rule', field: 'title', operator: 'contains', value: 'Dune' }
const unread: Rule = { type: 'rule', field: 'readStatus', operator: 'includesAny', value: ['unread'] }

function group(...rules: (Rule | GroupRule)[]): GroupRule {
  return { type: 'group', join: 'AND', rules }
}

function mountPanel(props: Record<string, unknown> = {}) {
  return mount(FilterPanel, {
    props: { modelValue: undefined, ...props },
    attachTo: document.body,
    global: {
      stubs: {
        BookFilterBuilder: { props: ['modelValue'], template: '<div data-testid="builder-stub"><button type="button">Match all</button></div>' },
      },
    },
  })
}

function lastFilter(wrapper: VueWrapper) {
  const events = wrapper.emitted<[GroupRule | undefined]>('update:modelValue')
  return events?.[events.length - 1]?.[0]
}

function option(wrapper: VueWrapper, label: string) {
  const found = wrapper.findAll('[role="option"]').find((item) => item.text().trim() === label)
  if (!found) throw new Error(`No option "${label}"`)
  return found
}

beforeAll(() => {
  // jsdom has no layout, so the listbox's scroll-to-highlighted call needs a stand-in.
  Element.prototype.scrollIntoView = vi.fn<() => void>()
})

afterEach(() => {
  document.body.innerHTML = ''
  cawpileEnabled.value = false
})

function optionLabels(wrapper: VueWrapper) {
  return wrapper.findAll('[role="option"]').map((item) => item.text().trim())
}

describe('FilterPanel', () => {
  it("opens a picked field's own control and applies its value as it is typed", async () => {
    const wrapper = mountPanel()

    await option(wrapper, 'Title').trigger('click')
    expect(wrapper.find('[data-testid="filter-rule-editor"]').exists()).toBe(true)
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()

    await wrapper.get('input[aria-label="Title value"]').setValue('Dune')

    expect(lastFilter(wrapper)).toEqual(group(dune))
    wrapper.unmount()
  })

  it('takes a rule out while its value is empty and puts it back in the same place', async () => {
    const wrapper = mountPanel({ modelValue: group(dune, unread), view: { kind: 'rule', index: 0 } })
    const input = wrapper.get('input[aria-label="Title value"]')

    await input.setValue('')
    expect(lastFilter(wrapper)).toEqual(group(unread))
    expect(wrapper.text()).toContain('Not applied until it has a value')

    await wrapper.setProps({ modelValue: lastFilter(wrapper) })
    await input.setValue('Hyperion')
    expect(lastFilter(wrapper)).toEqual(group({ ...dune, value: 'Hyperion' }, unread))
    wrapper.unmount()
  })

  it('lists the active filters, each one editable and removable, with Clear all', async () => {
    const wrapper = mountPanel({ modelValue: group(dune, unread) })

    const active = wrapper.get('[role="group"][aria-label="Active"]')
    expect(active.text()).toContain('Title contains Dune')
    expect(active.text()).toContain('Read Status is Unread')

    await active.get('button[aria-label="Remove Read Status is Unread"]').trigger('click')
    expect(lastFilter(wrapper)).toEqual(group(dune))

    await active
      .findAll('button')
      .find((button) => button.text() === 'Clear all')!
      .trigger('click')
    expect(lastFilter(wrapper)).toBeUndefined()

    await active.get('button[aria-label="Edit Title contains Dune"]').trigger('click')
    expect((wrapper.get('input[aria-label="Title value"]').element as HTMLInputElement).value).toBe('Dune')
    wrapper.unmount()
  })

  it('opens the existing checklist filter rather than starting a second one', async () => {
    const wrapper = mountPanel({ modelValue: group(unread) })

    await option(wrapper, 'Read Status').trigger('click')
    await flushPromises()
    await option(wrapper, 'Reading').trigger('click')

    expect(lastFilter(wrapper)).toEqual(group({ ...unread, value: ['unread', 'reading'] }))
    wrapper.unmount()
  })

  it('offers controlled author genders and applies a selected value', async () => {
    const wrapper = mountPanel()

    await option(wrapper, 'Author Gender').trigger('click')
    await flushPromises()
    await option(wrapper, 'Non-binary').trigger('click')

    expect(lastFilter(wrapper)).toEqual(group({ type: 'rule', field: 'authorGender', operator: 'includesAny', value: ['non_binary'] }))
    wrapper.unmount()
  })

  it('opens the builder for a group, which has no value panel of its own', async () => {
    const nested: GroupRule = { type: 'group', join: 'OR', rules: [dune, unread] }
    const wrapper = mountPanel({ modelValue: group(nested), view: { kind: 'rule', index: 0 } })

    expect(wrapper.find('[data-testid="filter-panel-builder"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('removes the rule a token opened and closes, since there is no list to go back to', async () => {
    const wrapper = mountPanel({ modelValue: group(dune, unread), view: { kind: 'rule', index: 1 } })

    await wrapper.get('button[aria-label="Remove this filter"]').trigger('click')

    expect(lastFilter(wrapper)).toEqual(group(dune))
    expect(wrapper.emitted('close')).toHaveLength(1)
    wrapper.unmount()
  })

  it("hands focus to a picked field's value control, so typing goes straight in", async () => {
    const wrapper = mountPanel()

    await option(wrapper, 'Title').trigger('click')
    await flushPromises()

    expect(document.activeElement).toBe(wrapper.get('input[aria-label="Title value"]').element)
    wrapper.unmount()
  })

  it('lands on the checked star and moves the rating with the arrow keys', async () => {
    const wrapper = mountPanel()

    await option(wrapper, 'Rating').trigger('click')
    await flushPromises()
    const four = wrapper.get('button[aria-label="4 stars"]')
    expect(document.activeElement).toBe(four.element)

    await four.trigger('keydown', { key: 'ArrowRight' })
    expect(lastFilter(wrapper)).toEqual(group({ type: 'rule', field: 'rating', operator: 'gte', value: 5 }))
    expect(document.activeElement).toBe(wrapper.get('button[aria-label="5 stars"]').element)

    await wrapper.get('button[aria-label="5 stars"]').trigger('keydown', { key: 'Home' })
    expect(lastFilter(wrapper)).toMatchObject(group({ type: 'rule', field: 'rating', operator: 'gte', value: 1 }))
    wrapper.unmount()
  })

  it('offers the CAWPILE fields right after Reading only while the CAWPILE setting is on', async () => {
    const wrapper = mountPanel()
    expect(optionLabels(wrapper)).not.toContain('Score')
    expect(wrapper.text()).not.toContain('CAWPILE')

    cawpileEnabled.value = true
    await flushPromises()

    const labels = optionLabels(wrapper)
    const start = labels.indexOf('Series Status') + 1
    expect(labels.slice(start, start + 10)).toEqual([
      'Score',
      'Kind',
      'Characters / Credibility',
      'Atmosphere / Authenticity',
      'Writing',
      'Plot / Personal impact',
      'Intrigue',
      'Logic',
      'Enjoyment',
      'Library',
    ])
    expect(wrapper.text()).toContain('CAWPILE')
    wrapper.unmount()
  })

  it('finds the CAWPILE fields by their full names while searching, as the headings drop away', async () => {
    cawpileEnabled.value = true
    const wrapper = mountPanel()

    await wrapper.get('input[type="search"]').setValue('cawpile')
    await flushPromises()
    expect(optionLabels(wrapper)).toEqual([
      'CAWPILE score',
      'CAWPILE kind',
      'CAWPILE Characters / Credibility',
      'CAWPILE Atmosphere / Authenticity',
      'CAWPILE Writing',
      'CAWPILE Plot / Personal impact',
      'CAWPILE Intrigue',
      'CAWPILE Logic',
      'CAWPILE Enjoyment',
    ])

    await wrapper.get('input[type="search"]').setValue('writing')
    await flushPromises()
    expect(optionLabels(wrapper)).toEqual(['CAWPILE Writing'])
    wrapper.unmount()
  })

  it('starts a CAWPILE slot at 8 in a whole-number box from 1 to 10 and holds back anything else', async () => {
    cawpileEnabled.value = true
    const wrapper = mountPanel()

    await option(wrapper, 'Writing').trigger('click')
    await flushPromises()
    const input = wrapper.get<HTMLInputElement>('input[aria-label="CAWPILE Writing value"]')
    expect(input.element.value).toBe('8')
    expect([input.attributes('min'), input.attributes('max'), input.attributes('step')]).toEqual(['1', '10', '1'])
    expect(document.activeElement).toBe(input.element)
    expect(lastFilter(wrapper)).toEqual(group({ type: 'rule', field: 'cawpileW', operator: 'gte', value: 8 }))
    expect(wrapper.get(`#${input.attributes('aria-describedby')}`).text()).toBe('A whole number from 1 to 10')

    for (const typed of ['11', '0', '7.5']) {
      await input.setValue(typed)
      expect(lastFilter(wrapper)).toBeUndefined()
      expect(input.attributes('aria-invalid')).toBe('true')
    }
    expect(wrapper.text()).toContain('Not applied until it has a value')

    await input.setValue('10')
    expect(lastFilter(wrapper)).toEqual(group({ type: 'rule', field: 'cawpileW', operator: 'gte', value: 10 }))
    expect(input.attributes('aria-invalid')).toBeUndefined()
    wrapper.unmount()
  })

  it('starts the CAWPILE score at 7.0 in tenths from 1.0 to 10.0 and refuses a second decimal', async () => {
    cawpileEnabled.value = true
    const wrapper = mountPanel()

    await option(wrapper, 'Score').trigger('click')
    await flushPromises()
    const input = wrapper.get<HTMLInputElement>('input[aria-label="CAWPILE score value"]')
    expect(input.element.value).toBe('7.0')
    expect([input.attributes('min'), input.attributes('max'), input.attributes('step')]).toEqual(['1', '10', '0.1'])
    expect(lastFilter(wrapper)).toEqual(group({ type: 'rule', field: 'cawpileScore', operator: 'gte', value: 7 }))
    expect(wrapper.text()).toContain('From 1.0 to 10.0, with one decimal place at most')

    await input.setValue('8.65')
    expect(lastFilter(wrapper)).toBeUndefined()
    expect(input.attributes('aria-invalid')).toBe('true')

    await input.setValue('8.6')
    expect(lastFilter(wrapper)).toEqual(group({ type: 'rule', field: 'cawpileScore', operator: 'gte', value: 8.6 }))
    wrapper.unmount()
  })

  it('picks the CAWPILE kind from Fiction and Non-fiction, starting at Fiction', async () => {
    cawpileEnabled.value = true
    const wrapper = mountPanel()

    await option(wrapper, 'Kind').trigger('click')
    await flushPromises()
    const kinds = wrapper.get('[role="radiogroup"][aria-label="CAWPILE kind"]')
    expect(kinds.findAll('[role="radio"]').map((radio) => radio.text())).toEqual(['Fiction', 'Non-fiction'])
    expect(kinds.get('[aria-checked="true"]').text()).toBe('Fiction')
    expect(document.activeElement).toBe(kinds.get('[aria-checked="true"]').element)
    expect(wrapper.find('button[aria-label="Change operator: is"]').exists()).toBe(true)
    expect(lastFilter(wrapper)).toEqual(group({ type: 'rule', field: 'cawpileKind', operator: 'eq', value: 'fiction' }))

    await kinds.get('[aria-checked="true"]').trigger('keydown', { key: 'ArrowDown' })
    expect(lastFilter(wrapper)).toEqual(group({ type: 'rule', field: 'cawpileKind', operator: 'eq', value: 'nonfiction' }))
    wrapper.unmount()
  })

  it('keeps saved CAWPILE rules readable and editable while the CAWPILE setting is off', async () => {
    const score: Rule = { type: 'rule', field: 'cawpileScore', operator: 'between', value: 7, valueTo: 8.9 }
    const kind: Rule = { type: 'rule', field: 'cawpileKind', operator: 'notEq', value: 'fiction' }
    const wrapper = mountPanel({ modelValue: group(score, kind) })

    const active = wrapper.get('[role="group"][aria-label="Active"]')
    expect(active.text()).toContain('CAWPILE score between 7.0 - 8.9')
    expect(active.text()).toContain('CAWPILE kind is not Fiction')
    expect(optionLabels(wrapper)).not.toContain('Score')

    await active.get('button[aria-label="Edit CAWPILE score between 7.0 - 8.9"]').trigger('click')
    expect((wrapper.get('input[aria-label="CAWPILE score minimum"]').element as HTMLInputElement).value).toBe('7.0')
    expect((wrapper.get('input[aria-label="CAWPILE score maximum"]').element as HTMLInputElement).value).toBe('8.9')
    wrapper.unmount()
  })

  it('reaches the Advanced builder from the field list', async () => {
    const wrapper = mountPanel({ modelValue: group(dune) })

    await wrapper
      .findAll('button')
      .find((button) => button.text().includes('Advanced builder'))!
      .trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-testid="builder-stub"]').exists()).toBe(true)
    expect(document.activeElement).toBe(wrapper.get('[data-testid="builder-stub"] button').element)
    wrapper.unmount()
  })
})
