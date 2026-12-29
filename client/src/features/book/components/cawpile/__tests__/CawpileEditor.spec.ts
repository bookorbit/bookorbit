import { mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CAWPILE_SLOTS, type CawpileRating } from '@bookorbit/types'
import { i18n } from '@/i18n'
import CawpileEditor from '../CawpileEditor.vue'

const scored: CawpileRating = { variant: 'nonfiction', scores: { c: 9, a: 8, w: 9, p: 7, i: 8, l: 8, e: 10 }, score: 8.4 }

let wrapper: VueWrapper | null = null

function mountEditor(props: Partial<InstanceType<typeof CawpileEditor>['$props']> = {}) {
  wrapper = mount(CawpileEditor, {
    attachTo: document.body,
    props: { saved: null, stars: null, busy: null, layout: 'popover', ...props },
  })
  return wrapper
}

function groups(editor: VueWrapper) {
  return editor.findAll('[role="radiogroup"]')
}

function groupName(editor: VueWrapper, index: number) {
  const id = groups(editor)[index]!.attributes('aria-labelledby')!
  return document.getElementById(id)?.textContent?.trim()
}

function checked(editor: VueWrapper, index: number) {
  return groups(editor)[index]!.find('[aria-checked="true"]')
}

function saveButton(editor: VueWrapper) {
  return editor.get('[data-cawpile-save]')
}

async function scoreAll(editor: VueWrapper, values: number[]) {
  for (const [index, value] of values.entries()) await groups(editor)[index]!.findAll('[role="radio"]')[value - 1]!.trigger('click')
}

beforeEach(() => {
  i18n.global.locale.value = 'en'
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
})

describe('CawpileEditor', () => {
  it('starts blank as fiction and keeps Save off until all seven are scored', async () => {
    const editor = mountEditor()

    expect(groups(editor)).toHaveLength(7)
    expect(groupName(editor, 0)).toBe('Characters')
    expect(editor.get('[aria-pressed="true"]').text()).toBe('Fiction')
    expect(editor.findAll('[aria-checked="true"]')).toHaveLength(0)
    expect(saveButton(editor).attributes('disabled')).toBeDefined()
    expect(editor.text()).toContain('Score all seven to save')

    await scoreAll(editor, [9, 8, 9])
    expect(editor.text()).toContain('3/7')
    expect(saveButton(editor).attributes('disabled')).toBeDefined()

    await scoreAll(editor, [9, 8, 9, 7, 8, 8, 10])
    expect(saveButton(editor).attributes('disabled')).toBeUndefined()
    expect(editor.text()).toContain('8.4')
    expect(editor.text()).toContain('4 stars')
  })

  it('shows half the whole-number score as stars, half stars included', async () => {
    const editor = mountEditor()

    await scoreAll(editor, [9, 9, 9, 9, 9, 9, 9])
    expect(editor.text()).toContain('9.0')
    expect(editor.text()).toContain('4.5 stars')

    await scoreAll(editor, [1, 1, 1, 1, 1, 1, 1])
    expect(editor.text()).toContain('0.5 stars')
  })

  it('saves the kind and exactly the seven slots', async () => {
    const editor = mountEditor()
    await scoreAll(editor, [9, 8, 9, 7, 8, 8, 10])

    await saveButton(editor).trigger('click')

    expect(editor.emitted('save')).toEqual([[{ variant: 'fiction', scores: { c: 9, a: 8, w: 9, p: 7, i: 8, l: 8, e: 10 } }]])
    expect(Object.keys((editor.emitted('save')![0]![0] as { scores: object }).scores)).toEqual([...CAWPILE_SLOTS])
  })

  it('renames the rows for non-fiction without changing their scores', async () => {
    const editor = mountEditor()
    await scoreAll(editor, [9, 8, 9, 7, 8, 8, 10])

    await editor.findAll('[role="group"] button')[1]!.trigger('click')

    expect(editor.get('[aria-pressed="true"]').text()).toBe('Non-fiction')
    expect(groupName(editor, 0)).toBe('Credibility')
    expect(groupName(editor, 3)).toBe('Personal impact')
    expect(checked(editor, 0).text()).toBe('9')
    await saveButton(editor).trigger('click')
    expect(editor.emitted('save')?.[0]?.[0]).toMatchObject({ variant: 'nonfiction' })
  })

  it('opens a scored read on its own scores and kind, with Remove', async () => {
    const editor = mountEditor({ saved: scored, stars: 4 })

    expect(editor.get('[aria-pressed="true"]').text()).toBe('Non-fiction')
    expect(CAWPILE_SLOTS.map((_slot, index) => checked(editor, index).text())).toEqual(['9', '8', '9', '7', '8', '8', '10'])
    expect(saveButton(editor).attributes('disabled')).toBeUndefined()

    const remove = editor.findAll('button').find((button) => button.text() === 'Remove')
    expect(remove).toBeDefined()
    await remove!.trigger('click')
    expect(editor.emitted('remove')).toHaveLength(1)
  })

  it('offers no Remove before anything is saved', () => {
    const editor = mountEditor()

    expect(editor.findAll('button').some((button) => button.text() === 'Remove')).toBe(false)
  })

  it('gives each row one tab stop and moves and sets the score with the arrow keys', async () => {
    const editor = mountEditor()
    const row = groups(editor)[0]!
    const stops = () => row.findAll('[role="radio"]').filter((radio) => radio.attributes('tabindex') === '0')
    expect(stops()).toHaveLength(1)
    expect(stops()[0]!.text()).toBe('1')

    await stops()[0]!.trigger('keydown', { key: 'ArrowRight' })
    expect(checked(editor, 0).text()).toBe('2')
    expect(document.activeElement?.textContent?.trim()).toBe('2')

    await checked(editor, 0).trigger('keydown', { key: 'End' })
    expect(checked(editor, 0).text()).toBe('10')
    await checked(editor, 0).trigger('keydown', { key: 'ArrowRight' })
    expect(checked(editor, 0).text()).toBe('10')

    await checked(editor, 0).trigger('keydown', { key: 'Home' })
    expect(checked(editor, 0).text()).toBe('1')
    await checked(editor, 0).trigger('keydown', { key: 'ArrowLeft' })
    expect(checked(editor, 0).text()).toBe('1')

    await checked(editor, 0).trigger('keydown', { key: 'ArrowDown' })
    expect(checked(editor, 0).text()).toBe('2')
    expect(stops()).toHaveLength(1)
    expect(stops()[0]!.text()).toBe('2')
  })

  it('shows the question of the row under the pointer, and describes each row with it', async () => {
    const editor = mountEditor()
    const hint = () =>
      editor
        .get('[data-cawpile-hint]')
        .findAll('p')
        .filter((line) => !line.classes().includes('invisible'))
        .map((line) => line.text())

    expect(hint()).toEqual(['Score each one from 1 to 10.'])
    await editor.findAll('[data-row]')[3]!.trigger('pointerenter')
    expect(hint()).toEqual(['Plot Did the story hold together and move?'])

    const describedBy = groups(editor)[3]!.attributes('aria-describedby')!
    expect(document.getElementById(describedBy)?.textContent?.replace(/\s+/g, ' ').trim()).toBe('Plot Did the story hold together and move?')
  })

  it.each([
    [5, 'Stars were set to 5 by hand.'],
    [4.5, 'Stars were set to 4.5 by hand.'],
    [null, 'Stars were removed by hand.'],
  ])('offers Match CAWPILE when the stars are %s', async (stars, note) => {
    const editor = mountEditor({ saved: scored, stars })

    const block = editor.get('[data-cawpile-hand-note]')
    expect(block.text()).toContain(note)
    await block.get('button').trigger('click')
    expect(editor.emitted('match')).toHaveLength(1)
  })

  it('leaves out the note while the stars are the ones the scores give', () => {
    expect(mountEditor({ saved: scored, stars: 4 }).find('[data-cawpile-hand-note]').exists()).toBe(false)
  })

  it('holds every action while a write is in flight', async () => {
    const editor = mountEditor({ saved: scored, stars: 5, busy: 'save' })

    expect(saveButton(editor).attributes('disabled')).toBeDefined()
    expect(saveButton(editor).find('svg').exists()).toBe(true)
    expect(editor.get('[data-cawpile-hand-note] button').attributes('disabled')).toBeDefined()
    await saveButton(editor).trigger('click')
    expect(editor.emitted('save')).toBeUndefined()
  })
})
