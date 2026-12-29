import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import SettingsEditorSheet from '../components/SettingsEditorSheet.vue'
import type { EditorMenuAction } from '../lib/editor-actions'

/**
 * The real menu opens on a pointer gesture jsdom does not raise, so its content is rendered flat.
 * What that costs is the open/closed state, which is reka's to get right rather than this file's.
 */
const DROPDOWN_STUBS = {
  DropdownMenu: { template: '<div><slot /></div>' },
  DropdownMenuTrigger: { template: '<div><slot /></div>' },
  DropdownMenuContent: { template: '<div><slot /></div>' },
  DropdownMenuItem: { emits: ['click'], template: '<button @click="$emit(\'click\')"><slot /></button>' },
  DropdownMenuSeparator: { template: '<hr />' },
}

function mountSheet(
  props: { dirty?: boolean; removable?: boolean; removeConfirm?: string; menuActions?: EditorMenuAction[]; armedAction?: string | null } = {},
) {
  return mount(SettingsEditorSheet, {
    props: { open: true, title: 'My Prowlarr', description: 'Settings for this indexer.', ...props },
    slots: { default: '<p>form body</p>' },
    global: { stubs: DROPDOWN_STUBS },
  })
}

/** One press of a mouse as the browser reports it. `nth` counts the clicks that belong together. */
function pressWithMouse(target: Element, nth: number, button = 0) {
  const event = { bubbles: true, cancelable: true, button, detail: nth }
  // Reka prevents the press of a click beside a sheet that stays open, and with it the mouse events, but not the click.
  const isMouse = target.dispatchEvent(new PointerEvent('pointerdown', { ...event, detail: 0, pointerType: 'mouse' }))
  const down = new MouseEvent('mousedown', event)
  if (isMouse) target.dispatchEvent(down)
  if (button === 0) target.dispatchEvent(new MouseEvent('click', event))
  return { movesFocus: !down.defaultPrevented }
}

function textOf(selector: string): string {
  return [...document.body.querySelectorAll(selector)].map((el) => el.textContent ?? '').join(' ')
}

function clickByText(text: string, within: ParentNode = document.body) {
  const button = [...within.querySelectorAll('button')].find((candidate) => (candidate.textContent ?? '').includes(text))
  if (button === undefined) throw new Error(`no button labelled "${text}"`)
  button.click()
}

/** The armed question and its two answers, which is the only place an action is actually run. */
function confirmation(): HTMLElement {
  const question = document.body.querySelector('[role="alert"]')
  if (question?.parentElement == null) throw new Error('nothing is awaiting confirmation')
  return question.parentElement
}

describe('SettingsEditorSheet', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('closes straight away when nothing has been typed', async () => {
    const wrapper = mountSheet({ dirty: false })
    await flushPromises()

    clickByText('Cancel')
    await flushPromises()

    expect(wrapper.emitted('cancel')).toHaveLength(1)
    expect(textOf('[role="dialog"]')).not.toContain('Discard your changes?')
  })

  /**
   * The inline form it replaces could not lose anything by being scrolled past. A sheet closes on
   * a scrim click and on Escape, so it has to ask before throwing typed changes away.
   */
  it('asks before discarding changes, and only closes once that is confirmed', async () => {
    const wrapper = mountSheet({ dirty: true })
    await flushPromises()

    clickByText('Cancel')
    await flushPromises()

    expect(wrapper.emitted('cancel')).toBeUndefined()
    expect(textOf('[role="dialog"]')).toContain('Discard your changes?')

    clickByText('Discard changes')
    await flushPromises()

    expect(wrapper.emitted('cancel')).toHaveLength(1)
  })

  it('offers no remove action while there is nothing yet to remove', async () => {
    mountSheet({ removable: false })
    await flushPromises()

    expect(textOf('[role="dialog"]')).not.toContain('Delete')
  })

  /**
   * The question is answered in the footer rather than in a dialog: a dialog over the sheet hides
   * and slides the sheet away, so the record being removed leaves the screen mid-question.
   */
  it('asks in the footer before removing, and says what the removal costs', async () => {
    const wrapper = mountSheet({ removable: true, removeConfirm: 'Delete this source?' })
    await flushPromises()

    clickByText('Delete')
    await flushPromises()

    expect(wrapper.emitted('remove')).toBeUndefined()
    expect(textOf('[role="alert"]')).toContain('Delete this source?')

    clickByText('Delete', confirmation())
    await flushPromises()

    expect(wrapper.emitted('remove')).toHaveLength(1)
  })

  it('opens with the question already asked when a list row armed it', async () => {
    const wrapper = mountSheet({ removable: true, removeConfirm: 'Delete this source?', armedAction: 'remove' })
    await flushPromises()

    expect(textOf('[role="alert"]')).toContain('Delete this source?')
    expect(wrapper.emitted('remove')).toBeUndefined()

    clickByText('Delete', confirmation())
    await flushPromises()

    expect(wrapper.emitted('remove')).toHaveLength(1)
  })

  it('removes nothing when the question is dismissed', async () => {
    const wrapper = mountSheet({ removable: true })
    await flushPromises()

    clickByText('Delete')
    await flushPromises()

    clickByText('Cancel', confirmation())
    await flushPromises()

    expect(wrapper.emitted('remove')).toBeUndefined()
    expect(document.body.querySelector('[role="alert"]')).toBeNull()
  })

  it.each(['Enter', ' '])('does not take the held key that asked the question (%j) for the answer to it', async (key) => {
    const wrapper = mountSheet({ removable: true, armedAction: 'remove' })
    await flushPromises()
    const answer = confirmation().querySelector('button')!
    /** As a browser does it: a key on a button is a click, unless somebody prevents it. */
    const keyDown = (repeat: boolean) => {
      if (answer.dispatchEvent(new KeyboardEvent('keydown', { key, repeat, bubbles: true, cancelable: true }))) answer.click()
    }

    for (let held = 0; held < 20; held += 1) keyDown(true)
    await flushPromises()
    expect(wrapper.emitted('remove')).toBeUndefined()
    expect(document.body.contains(answer)).toBe(true)

    keyDown(false)
    expect(wrapper.emitted('remove')).toHaveLength(1)
  })

  /**
   * Anything acting on what the record is built on rather than on the record itself, such as the
   * plugin behind a source. It is one menu so the form keeps a single row of buttons under it.
   */
  it('runs a menu action that asks nothing on the first click', async () => {
    const wrapper = mountSheet({ menuActions: [{ id: 'plugin-update', label: 'Update plugin' }] })
    await flushPromises()

    clickByText('Update plugin')
    await flushPromises()

    expect(wrapper.emitted('action')).toEqual([['plugin-update']])
  })

  it('holds a menu action that asks first until the question is answered', async () => {
    const wrapper = mountSheet({
      menuActions: [
        {
          id: 'plugin-remove',
          label: 'Delete plugin',
          danger: true,
          confirm: 'Delete the Demo plugin?',
          consequence: '1 source and its credential will be permanently deleted.',
        },
      ],
    })
    await flushPromises()

    clickByText('Delete plugin')
    await flushPromises()

    expect(wrapper.emitted('action')).toBeUndefined()
    expect(textOf('[role="alert"]')).toContain('1 source and its credential will be permanently deleted.')

    clickByText('Delete plugin', confirmation())
    await flushPromises()

    expect(wrapper.emitted('action')).toEqual([['plugin-remove']])
  })

  it('keeps the place of a notice, so that what appears in it is announced', async () => {
    const wrapper = mount(SettingsEditorSheet, {
      props: { open: true, title: 'Home', description: 'A channel.', saveLabel: 'Save anyway' },
      slots: { notice: '<p>It did not arrive.</p>' },
      global: { stubs: DROPDOWN_STUBS },
    })
    await flushPromises()
    expect(textOf('footer [role="status"]')).toBe('It did not arrive.')

    clickByText('Save anyway')
    expect(wrapper.emitted('save')).toHaveLength(1)
    wrapper.unmount()

    mountSheet()
    await flushPromises()
    expect(document.body.querySelector('footer [role="status"]')?.childElementCount).toBe(0)
  })

  describe('a double click', () => {
    const button = (text: string) => [...document.body.querySelectorAll('button')].find((each) => each.textContent?.trim() === text)!
    const overlay = () => document.body.querySelector('[data-slot="sheet-overlay"]')!
    /** Listeners for presses outside start a moment after the sheet is there. */
    const opened = async (props: { step?: string } = {}) => {
      const wrapper = mountSheet(props as never)
      await flushPromises()
      await new Promise((resolve) => setTimeout(resolve))
      return wrapper
    }

    it('does nothing in a step it did not begin in', async () => {
      const wrapper = await opened({ step: 'form' })
      pressWithMouse(button('Save'), 1)
      await wrapper.setProps({ step: 'confirm' })
      expect(pressWithMouse(button('Cancel'), 2)).toEqual({ movesFocus: false })
      expect(wrapper.emitted('cancel')).toBeUndefined()

      pressWithMouse(button('Cancel'), 1)
      expect(wrapper.emitted('cancel')).toHaveLength(1)
    })

    it('is two clicks within a step', async () => {
      const wrapper = await opened({ step: 'form' })
      pressWithMouse(button('Save'), 1)
      expect(pressWithMouse(button('Save'), 2)).toEqual({ movesFocus: true })
      expect(wrapper.emitted('save')).toHaveLength(2)
    })

    it('does nothing in a sheet that is closing, or was opened by its first half', async () => {
      const wrapper = await opened({ step: 'form' })
      pressWithMouse(button('Save'), 1)
      const save = button('Save')
      await wrapper.setProps({ open: false })
      pressWithMouse(save, 2)
      expect(wrapper.emitted('save')).toHaveLength(1)

      await wrapper.setProps({ open: true })
      pressWithMouse(button('Save'), 2)
      expect(wrapper.emitted('save')).toHaveLength(1)
    })

    it('leaves the sheet open that its first half opened, which a click beside it closes', async () => {
      const wrapper = await opened({ step: 'pick' })
      pressWithMouse(overlay(), 2)
      pressWithMouse(overlay(), 1, 2)
      // Let go outside the window, so no click comes of it.
      overlay().dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'mouse' }))
      pressWithMouse(button('Save'), 1)
      expect(wrapper.emitted('cancel')).toBeUndefined()

      pressWithMouse(overlay(), 1)
      expect(wrapper.emitted('cancel')).toHaveLength(1)
    })

    it('is nothing special for a sheet without steps', async () => {
      const wrapper = await opened()
      pressWithMouse(button('Save'), 2)
      expect(wrapper.emitted('save')).toHaveLength(1)
      pressWithMouse(overlay(), 2)
      await flushPromises()
      expect(wrapper.emitted('cancel')).toHaveLength(1)
    })
  })
})
