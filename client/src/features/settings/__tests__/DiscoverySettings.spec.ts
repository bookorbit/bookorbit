import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_DISCOVERY_CONFIG, Permission } from '@bookorbit/types'
import { i18n } from '@/i18n'
import DiscoverySettings from '../DiscoverySettings.vue'

const mocks = vi.hoisted(() => ({
  api: vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(),
  hasPermission: vi.fn<(permission: string) => boolean>(),
}))
vi.mock('@/lib/api', () => ({ api: mocks.api }))
vi.mock('@/features/auth/composables/usePermissions', () => ({ usePermissions: () => ({ hasPermission: mocks.hasPermission }) }))
vi.mock('vue-sonner', () => ({ toast: { success: vi.fn<(message: string) => void>() } }))

describe('Discovery settings', () => {
  beforeEach(() => {
    i18n.global.locale.value = 'en'
    mocks.hasPermission.mockImplementation((permission) => permission === Permission.ManageMetadataConfig)
    mocks.api.mockReset().mockResolvedValueOnce(Response.json(DEFAULT_DISCOVERY_CONFIG))
  })

  it('loads and saves the marketplace and locations independently of metadata providers', async () => {
    const wrapper = mount(DiscoverySettings)
    await flushPromises()
    expect(wrapper.findAll('[role="switch"][aria-checked="true"]')).toHaveLength(4)
    expect(wrapper.get('#discovery-goodreads').attributes('aria-checked')).toBe('false')
    expect(wrapper.get('select').element.value).toBe('audible.com')
    await wrapper.get('select').setValue('audible.co.uk')
    await wrapper.get('#discovery-dashboard').trigger('click')
    await wrapper.get('#discovery-goodreads').trigger('click')
    const expected = {
      ...DEFAULT_DISCOVERY_CONFIG,
      dashboard: false,
      audible: { enabled: true, domain: 'audible.co.uk' },
      goodreads: { enabled: true },
    }
    mocks.api.mockResolvedValueOnce(Response.json(expected))
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(mocks.api.mock.calls.map(([url]) => url)).toEqual(['/api/v1/discover/config', '/api/v1/discover/config'])
    expect(mocks.api.mock.calls[1]![1]).toMatchObject({ method: 'PUT', body: JSON.stringify(expected) })
    expect(wrapper.get('[type="submit"]').attributes('disabled')).toBeDefined()
    wrapper.unmount()
  })

  it('keeps location preferences while disabled and allows discarding a failed save', async () => {
    const wrapper = mount(DiscoverySettings)
    await flushPromises()
    await wrapper.get('#discovery-enabled').trigger('click')
    expect(wrapper.get('#discovery-book').attributes('aria-checked')).toBe('true')
    expect(wrapper.get('#discovery-book').attributes('disabled')).toBeDefined()
    expect(wrapper.get('select').element.disabled).toBe(true)
    mocks.api.mockResolvedValueOnce(new Response(null, { status: 503 }))
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(wrapper.find('[role="alert"]').exists()).toBe(true)
    await wrapper.get('button[type="button"]:not([role])').trigger('click')
    expect(wrapper.get('#discovery-enabled').attributes('aria-checked')).toBe('true')
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('asks for a source while discovery is on and discards nested edits', async () => {
    const wrapper = mount(DiscoverySettings)
    await flushPromises()
    await wrapper.get('#discovery-audible').trigger('click')
    expect(wrapper.get('[role="alert"]').text()).toBe('Turn on at least one source, or turn discovery off.')
    expect(wrapper.get('select').element.disabled).toBe(true)
    expect(wrapper.get('[type="submit"]').attributes('disabled')).toBeDefined()
    await wrapper.get('#discovery-enabled').trigger('click')
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(wrapper.get('[type="submit"]').attributes('disabled')).toBeUndefined()
    await wrapper.get('button[type="button"]:not([role])').trigger('click')
    expect(wrapper.get('#discovery-audible').attributes('aria-checked')).toBe('true')
    expect(wrapper.get('[type="submit"]').attributes('disabled')).toBeDefined()
    wrapper.unmount()
  })

  it('does not load or expose controls without admin access', async () => {
    mocks.hasPermission.mockReturnValue(false)
    const wrapper = mount(DiscoverySettings)
    await flushPromises()
    expect(mocks.api).not.toHaveBeenCalled()
    expect(wrapper.find('form').exists()).toBe(false)
    wrapper.unmount()
  })
})
