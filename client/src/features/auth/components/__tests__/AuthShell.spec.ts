import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { computed } from 'vue'
import AuthGalaxy from '../AuthGalaxy.vue'
import AuthShell from '../AuthShell.vue'

const viewport = vi.hoisted(() => ({ split: true }))

vi.mock('@vueuse/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@vueuse/core')>()
  return { ...actual, useMediaQuery: () => computed(() => viewport.split) }
})

vi.mock('../AuthAppearanceToolbar.vue', () => ({ default: { name: 'AuthAppearanceToolbar', template: '<div />' } }))

function mountShell(wide = false) {
  return mount(AuthShell, { props: { heading: 'Sign in to your account', description: 'Welcome', wide }, slots: { default: '<form />' } })
}

beforeEach(() => {
  viewport.split = true
  setActivePinia(createPinia())
})

describe('AuthShell', () => {
  it('names the form after its heading and reads the logo as the app name', () => {
    const wrapper = mountShell()
    const section = wrapper.get('section')

    expect(wrapper.get(`#${section.attributes('aria-labelledby')}`).text()).toBe('Sign in to your account')
    expect(section.get('.sr-only').text()).toBe('BookOrbit')
    expect(section.find('form').exists()).toBe(true)
  })

  it('hides the galaxy from assistive technology and lets clicks through it', () => {
    const galaxy = mountShell().getComponent(AuthGalaxy)

    expect(galaxy.attributes('aria-hidden')).toBe('true')
    expect(galaxy.classes()).toContain('pointer-events-none')
  })

  it('puts the galaxy above the form when the window is not wide enough for both', () => {
    expect(mountShell().find('.auth-galaxy-band').exists()).toBe(false)

    viewport.split = false

    expect(mountShell().find('.auth-galaxy-band').exists()).toBe(true)
    expect(mountShell(true).classes()).toContain('is-tall')
  })
})
