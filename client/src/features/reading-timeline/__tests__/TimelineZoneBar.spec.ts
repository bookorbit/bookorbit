import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { activateI18nLocale } from '@/i18n'
import TimelineZoneBar from '../components/TimelineZoneBar.vue'
import { button, textOf } from './fixtures'

const mocks = vi.hoisted(() => ({
  api: vi.fn<(path: string, init: RequestInit) => Promise<Response>>(),
  me: vi.fn<() => Promise<void>>(),
  toastError: vi.fn<(message: string) => void>(),
}))

vi.mock('@/lib/api', () => ({ api: mocks.api }))
vi.mock('@/features/auth/composables/useAuth', () => ({ useAuth: () => ({ me: mocks.me }) }))
vi.mock('vue-sonner', () => ({ toast: { error: mocks.toastError } }))

const mountBar = () => mount(TimelineZoneBar, { props: { browserZone: 'America/New_York' } })

describe('TimelineZoneBar', () => {
  beforeEach(() => {
    activateI18nLocale('en')
    vi.resetAllMocks()
    mocks.api.mockResolvedValue(new Response(null, { status: 200 }))
    mocks.me.mockResolvedValue()
  })

  it("says how days are counted, what the browser's zone is, and what else would move", () => {
    const wrapper = mountBar()
    expect(wrapper.get('section').attributes('aria-label')).toBe('Days are counted in UTC.')
    const text = textOf(wrapper)
    for (const part of ['Days are counted in UTC.', 'New York', 'Statistics', 'streak']) expect(text).toContain(part)
    expect(mocks.api).not.toHaveBeenCalled()
  })

  it("saves the browser's zone to the account with one click, then says so", async () => {
    let loaded = () => {}
    mocks.me.mockReturnValue(new Promise((resolve) => (loaded = resolve)))
    const wrapper = mountBar()
    await button(wrapper, 'Use New York').trigger('click')
    await flushPromises()

    expect(mocks.api).toHaveBeenCalledTimes(1)
    const [path, init] = mocks.api.mock.calls[0]!
    expect([path, init.method]).toEqual(['/api/v1/users/me/settings', 'PATCH'])
    expect(JSON.parse(String(init.body))).toEqual({ settings: { timezone: 'America/New_York' } })
    expect(wrapper.emitted('saved')).toBeUndefined()

    loaded()
    await flushPromises()
    expect(wrapper.emitted('saved')).toHaveLength(1)
    expect(mocks.toastError).not.toHaveBeenCalled()
  })

  it('saves once however often it is clicked', async () => {
    mocks.api.mockReturnValue(new Promise(() => {}))
    const wrapper = mountBar()
    await button(wrapper, 'Use New York').trigger('click')
    await button(wrapper, 'Use New York').trigger('click')
    expect(mocks.api).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['refuses', () => mocks.api.mockResolvedValueOnce(new Response(null, { status: 500 }))],
    ['cannot be reached', () => mocks.api.mockRejectedValueOnce(new TypeError('Failed to fetch'))],
  ])('says the zone was not saved when the server %s, and can be tried again', async (_what, arrange) => {
    arrange()
    const wrapper = mountBar()
    await button(wrapper, 'Use New York').trigger('click')
    await flushPromises()
    expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith('The time zone could not be saved.')
    expect(wrapper.emitted('saved')).toBeUndefined()

    await button(wrapper, 'Use New York').trigger('click')
    await flushPromises()
    expect(wrapper.emitted('saved')).toHaveLength(1)
  })

  it('can be put away without changing anything', async () => {
    const wrapper = mountBar()
    await button(wrapper, 'Not now').trigger('click')
    expect(wrapper.emitted('dismiss')).toHaveLength(1)
    expect(mocks.api).not.toHaveBeenCalled()
  })
})
