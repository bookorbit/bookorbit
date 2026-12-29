import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { ref } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Permission } from '@bookorbit/types'
import { i18n } from '@/i18n'
import { api } from '@/lib/api'
import DatabaseCollationWarning from '../DatabaseCollationWarning.vue'

const allowed = ref(true)
vi.mock('@/lib/api', () => ({ api: vi.fn<typeof api>() }))
vi.mock('@/features/auth/composables/usePermissions', () => ({
  usePermissions: () => ({ hasPermission: (permission: Permission) => allowed.value && permission === Permission.ManageAppSettings }),
}))

describe('DatabaseCollationWarning', () => {
  let wrapper: VueWrapper
  beforeEach(() => {
    vi.resetAllMocks()
    i18n.global.locale.value = 'en'
    allowed.value = true
  })
  afterEach(() => wrapper.unmount())

  it('only checks for settings operators and hides the warning when access is removed', async () => {
    allowed.value = false
    vi.mocked(api).mockResolvedValue(new Response('true'))
    wrapper = mount(DatabaseCollationWarning)
    await flushPromises()
    expect(api).not.toHaveBeenCalled()
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)

    allowed.value = true
    await flushPromises()
    expect(api).toHaveBeenCalledWith('/api/v1/health/collation-mismatch', expect.objectContaining({ signal: expect.any(AbortSignal) }))
    const alert = wrapper.get('[role="alert"]')
    expect(alert.text()).toContain(i18n.global.t('components.databaseCollation.warning'))
    expect(alert.get('a').attributes('href')).toMatch(/docs\/POSTGRES_COLLATION\.md$/)

    allowed.value = false
    await flushPromises()
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
  })

  it.each([
    [200, 'false'],
    [200, '"true"'],
    [200, 'invalid'],
    [404, 'true'],
    [503, 'true'],
  ] as const)('stays silent for HTTP %s with body %s', async (status, body) => {
    vi.mocked(api).mockResolvedValue(new Response(body, { status }))
    wrapper = mount(DatabaseCollationWarning)
    await flushPromises()
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
  })
})
