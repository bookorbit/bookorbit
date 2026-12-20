import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import type { CawpileRating } from '@bookorbit/types'
import { i18n } from '@/i18n'
import type { CawpilePersist } from '@/features/book/lib/cawpile'
import CawpileRatingControl from '../CawpileRatingControl.vue'

const state = vi.hoisted(() => ({
  settings: {} as { cawpileRatings?: boolean },
  toastError: vi.fn<(message: string) => void>(),
}))

vi.mock('@/features/auth/composables/useAuth', () => ({ useAuth: () => ({ user: ref({ id: 1, settings: state.settings }) }) }))
vi.mock('vue-sonner', () => ({ toast: { error: state.toastError, success: vi.fn<() => void>() } }))

const scored: CawpileRating = { variant: 'fiction', scores: { c: 9, a: 8, w: 9, p: 7, i: 8, l: 8, e: 10 }, score: 8.4 }

let wrapper: VueWrapper | null = null

function mountControl(props: Partial<InstanceType<typeof CawpileRatingControl>['$props']> = {}) {
  const persist = vi.fn<CawpilePersist>().mockResolvedValue(true)
  wrapper = mount(CawpileRatingControl, { attachTo: document.body, props: { cawpile: null, stars: null, persist, ...props } })
  return { control: wrapper, persist: (props.persist as typeof persist | undefined) ?? persist }
}

function editor() {
  return document.body.querySelector('[role="dialog"]')
}

async function open(control: VueWrapper) {
  await control.get('button').trigger('click')
  await flushPromises()
}

function button(label: string) {
  return [...document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((item) => item.textContent?.trim() === label)
}

beforeEach(() => {
  i18n.global.locale.value = 'en'
  state.settings = { cawpileRatings: true }
  state.toastError.mockReset()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
})

describe('CawpileRatingControl', () => {
  it('renders nothing while the account setting is off', () => {
    state.settings = {}
    const { control } = mountControl({ cawpile: scored, stars: 4 })

    expect(control.find('button').exists()).toBe(false)
    expect(control.html()).not.toContain('CAWPILE')
  })

  it('opens the editor from the chip and moves focus into the first row', async () => {
    const { control } = mountControl({ stars: 4 })

    await open(control)

    expect(editor()?.querySelector('h2')?.textContent).toBe('Rate with CAWPILE')
    expect(document.activeElement?.getAttribute('role')).toBe('radio')
    expect(document.activeElement?.closest('[role="radiogroup"]')).toBe(editor()!.querySelector('[role="radiogroup"]'))
  })

  it('saves through the place it sits in and closes', async () => {
    const { control, persist } = mountControl({ cawpile: scored, stars: 4 })
    await open(control)

    button('Save')!.click()
    await flushPromises()

    expect(persist).toHaveBeenCalledWith({ variant: 'fiction', scores: scored.scores })
    expect(editor()).toBeNull()
    expect(state.toastError).not.toHaveBeenCalled()
  })

  it('removes with a null request', async () => {
    const { control, persist } = mountControl({ cawpile: scored, stars: 4 })
    await open(control)

    button('Remove')!.click()
    await flushPromises()

    expect(persist).toHaveBeenCalledWith(null)
  })

  it('keeps the editor open with a toast when the save fails', async () => {
    const persist = vi.fn<CawpilePersist>().mockResolvedValue(false)
    const { control } = mountControl({ cawpile: scored, stars: 4, persist })
    await open(control)

    button('Save')!.click()
    await flushPromises()

    expect(state.toastError).toHaveBeenCalledWith('The CAWPILE rating could not be saved.')
    expect(editor()).not.toBeNull()
  })

  it('matches the stars by saving the same scores again and stays open', async () => {
    const { control, persist } = mountControl({ cawpile: scored, stars: 5 })
    await open(control)

    button('Match CAWPILE')!.click()
    await flushPromises()

    expect(persist).toHaveBeenCalledWith({ variant: 'fiction', scores: scored.scores })
    expect(editor()).not.toBeNull()
  })

  it('keeps focus in the editor when Match takes away the note it was on', async () => {
    const persist = vi.fn<CawpilePersist>(async () => {
      await wrapper!.setProps({ stars: 4 })
      return true
    })
    const { control } = mountControl({ cawpile: scored, stars: 5, persist })
    await open(control)

    const match = button('Match CAWPILE')!
    match.focus()
    match.click()
    await flushPromises()

    expect(editor()?.querySelector('[data-cawpile-hand-note]')).toBeNull()
    expect(document.activeElement?.getAttribute('role')).toBe('radio')
    expect(editor()?.contains(document.activeElement)).toBe(true)
  })

  it('puts focus back on the button a failed write left', async () => {
    const persist = vi.fn<CawpilePersist>(async () => {
      ;(document.activeElement as HTMLElement | null)?.blur()
      return false
    })
    const { control } = mountControl({ cawpile: scored, stars: 4, persist })
    await open(control)

    const save = button('Save')!
    save.focus()
    save.click()
    await flushPromises()

    expect(state.toastError).toHaveBeenCalledWith('The CAWPILE rating could not be saved.')
    expect(document.activeElement).toBe(button('Save'))
  })

  it('shows a locked score without opening anything, and hides an empty chip on a locked rating', async () => {
    const { control } = mountControl({ cawpile: scored, stars: 4, readonly: true })
    expect(control.get('button').attributes('aria-disabled')).toBe('true')
    await open(control)
    expect(editor()).toBeNull()

    control.unmount()
    wrapper = mount(CawpileRatingControl, { props: { cawpile: null, stars: 4, readonly: true, persist: vi.fn<CawpilePersist>() } })
    expect(wrapper.find('button').exists()).toBe(false)
  })
})
