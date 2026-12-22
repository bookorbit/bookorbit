import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { activateI18nLocale } from '@/i18n'
import SessionDialogFrame from '../SessionDialogFrame.vue'
import { dialogButton, dialogError, dialogOpen, dialogText, dialogTitle, pressEscape, submitDialog } from './dialog'

async function mountFrame(props: Partial<InstanceType<typeof SessionDialogFrame>['$props']> = {}) {
  const wrapper = mount(SessionDialogFrame, {
    props: {
      title: 'Move sitting',
      submitLabel: 'Move',
      busy: false,
      open: true,
      'onUpdate:open': (open: boolean) => wrapper.setProps({ open }),
      ...props,
    },
    slots: { default: '<p>Forty-eight minutes</p>' },
    attachTo: document.body,
  })
  await nextTick()
  return wrapper
}

enableAutoUnmount(afterEach)

describe('SessionDialogFrame', () => {
  beforeEach(() => activateI18nLocale('en'))

  it('is a dialog named by its title, around what it is given', async () => {
    await mountFrame()
    expect(dialogTitle()).toBe('Move sitting')
    expect(dialogText()).toContain('Forty-eight minutes')
    expect(dialogError()).toBeNull()
  })

  it('is not there while closed', async () => {
    await mountFrame({ open: false })
    expect(dialogOpen()).toBe(false)
  })

  it('names a problem as an alert', async () => {
    await mountFrame({ error: 'The sitting could not be moved. Try again.' })
    expect(dialogError()).toBe('The sitting could not be moved. Try again.')
  })

  it('submits once, by its button or by Enter', async () => {
    const wrapper = await mountFrame()
    expect(dialogButton('Move').attributes('type')).toBe('submit')
    await submitDialog()
    expect(wrapper.emitted('submit')).toHaveLength(1)
    expect(dialogOpen()).toBe(true)
  })

  it.each([
    ['Close', () => dialogButton('Close').trigger('click')],
    ['Cancel', () => dialogButton('Cancel').trigger('click')],
    ['Escape', pressEscape],
  ])('closes with %s, without submitting', async (_how, close) => {
    const wrapper = await mountFrame()
    await close()
    expect(dialogOpen()).toBe(false)
    expect(wrapper.emitted('submit')).toBeUndefined()
  })

  it('neither submits again nor closes while the change is on its way', async () => {
    const wrapper = await mountFrame({ busy: true })
    expect(dialogButton('Move').attributes('disabled')).toBeDefined()
    expect(dialogButton('Cancel').attributes('disabled')).toBeDefined()

    await submitDialog()
    await dialogButton('Close').trigger('click')
    await pressEscape()
    expect(wrapper.emitted('submit')).toBeUndefined()
    expect(dialogOpen()).toBe(true)
  })

  it('can be closed while it works when that work can be stopped', async () => {
    await mountFrame({ busy: true, stoppable: true })
    expect(dialogButton('Move').attributes('disabled')).toBeDefined()
    await dialogButton('Cancel').trigger('click')
    expect(dialogOpen()).toBe(false)
  })

  it('can hold back the submit while something is missing, and still be closed', async () => {
    const wrapper = await mountFrame({ submitDisabled: true })
    expect(dialogButton('Move').attributes('disabled')).toBeDefined()
    await submitDialog()
    expect(wrapper.emitted('submit')).toBeUndefined()
    await dialogButton('Cancel').trigger('click')
    expect(dialogOpen()).toBe(false)
  })
})
