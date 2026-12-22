import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { ref } from 'vue'
import type { UserSettings } from '@bookorbit/types'

const { apiMock, loginOptionsRequest, meMock } = vi.hoisted(() => ({
  apiMock: vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(),
  loginOptionsRequest: vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(),
  meMock: vi.fn<() => Promise<void>>(),
}))

const currentUser = ref({
  id: 1,
  name: 'Reader',
  username: 'reader',
  email: 'reader@example.test',
  avatarUrl: null,
  provisioningMethod: 'oidc',
  authenticationMethod: 'oidc',
  settings: { timezone: 'UTC' } as UserSettings,
})

vi.mock('@/lib/api', () => ({ api: apiMock, fetchWithAuthProxyRecovery: loginOptionsRequest }))
vi.mock('vue-sonner', () => ({ toast: { success: vi.fn<(message: string) => void>(), error: vi.fn<(message: string) => void>() } }))
vi.mock('@/features/auth/composables/useAuth', () => ({ useAuth: () => ({ user: currentUser, me: meMock }) }))
vi.mock('@/features/auth/composables/usePermissions', () => ({ usePermissions: () => ({ isDemoRestrictedAccount: ref(false) }) }))
vi.mock('@/features/auth/composables/useProfileAvatar', () => ({
  MAX_PROFILE_AVATAR_BYTES: 5 * 1024 * 1024,
  useProfileAvatar: () => ({
    uploading: ref(false),
    removing: ref(false),
    uploadAvatar: vi.fn<(file: File) => Promise<string | null>>(),
    removeAvatar: vi.fn<() => Promise<string | null>>(),
  }),
}))
vi.mock('@/composables/useChangePasswordDialog', () => ({ useChangePasswordDialog: () => ({ open: vi.fn<() => void>() }) }))
vi.mock('@/features/onboarding/composables/useOnboardingTour', () => ({ useOnboardingTour: () => ({ resetTour: vi.fn<() => Promise<void>>() }) }))

import AccountSettings from '../AccountSettings.vue'
import { i18n } from '@/i18n'
import { useLoginOptions } from '@/features/auth/composables/useLoginOptions'

function respondWithLoginOptions(passwordLoginEnabled: boolean) {
  loginOptionsRequest.mockResolvedValue({
    ok: true,
    json: () => Promise.resolve({ passwordLoginEnabled, allowRegistration: false, oidcProviders: [] }),
  } as Response)
}

async function mountAccountSettings() {
  const wrapper = mount(AccountSettings, {
    global: { stubs: { AchievementResetSetting: true, UserAvatar: true, ConfirmDialog: true, SettingsPageHeader: true } },
  })
  await flushPromises()
  return wrapper
}

function settingsPatchBodies(): unknown[] {
  return apiMock.mock.calls
    .filter(([url, init]) => url === '/api/v1/users/me/settings' && init?.method === 'PATCH')
    .map(([, init]) => JSON.parse(String(init?.body)))
}

async function clickButton(wrapper: Awaited<ReturnType<typeof mountAccountSettings>>, key: string) {
  const button = wrapper.findAll('button').find((candidate) => candidate.text() === i18n.global.t(key))
  expect(button).toBeDefined()
  await button!.trigger('click')
  await flushPromises()
}

describe('AccountSettings timezone preference', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useLoginOptions().loginOptions.value = null
    currentUser.value.settings = { timezone: 'UTC' }
    apiMock.mockResolvedValue({ ok: true, json: () => Promise.resolve([]) } as Response)
  })

  it.each([
    ['password login is enabled', true],
    ['password login is disabled (SSO-only)', false],
  ])('renders the timezone selector when %s', async (_label, passwordLoginEnabled) => {
    respondWithLoginOptions(passwordLoginEnabled)

    const wrapper = await mountAccountSettings()

    expect(useLoginOptions().loginOptions.value?.passwordLoginEnabled).toBe(passwordLoginEnabled)
    expect(wrapper.find('select#account-timezone').exists()).toBe(true)
  })

  it('saves a changed timezone in SSO-only mode', async () => {
    respondWithLoginOptions(false)
    const wrapper = await mountAccountSettings()

    await wrapper.find('select#account-timezone').setValue('Europe/Berlin')
    const saveButton = wrapper.findAll('button').find((button) => button.text() === i18n.global.t('settings.account.profile.save'))
    expect(saveButton).toBeDefined()
    await saveButton!.trigger('click')
    await flushPromises()

    expect(settingsPatchBodies()).toEqual([{ settings: { timezone: 'Europe/Berlin' } }])
    expect(meMock).toHaveBeenCalledOnce()
  })
})

describe('AccountSettings clock preference', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useLoginOptions().loginOptions.value = null
    currentUser.value.settings = { timezone: 'UTC' }
    apiMock.mockResolvedValue({ ok: true, json: () => Promise.resolve([]) } as Response)
    respondWithLoginOptions(true)
  })

  it.each([
    ['nothing is saved', undefined, 'auto'],
    ['Automatic was chosen again', null, 'auto'],
    ['the 12-hour clock is saved', '12h', '12h'],
    ['the 24-hour clock is saved', '24h', '24h'],
  ] as const)('shows the saved clock when %s', async (_label, clockFormat, shown) => {
    currentUser.value.settings = { timezone: 'UTC', clockFormat }

    const wrapper = await mountAccountSettings()

    expect(wrapper.find<HTMLSelectElement>('select#account-clock-format').element.value).toBe(shown)
    expect(wrapper.text()).not.toContain(i18n.global.t('settings.account.feedback.unsavedChanges'))
  })

  it('saves a changed clock without resending the timezone', async () => {
    const wrapper = await mountAccountSettings()

    await wrapper.find('select#account-clock-format').setValue('24h')
    expect(wrapper.text()).toContain(i18n.global.t('settings.account.feedback.unsavedChanges'))
    await clickButton(wrapper, 'settings.account.profile.save')

    expect(settingsPatchBodies()).toEqual([{ settings: { clockFormat: '24h' } }])
    expect(meMock).toHaveBeenCalledOnce()
  })

  it('clears the saved clock when Automatic is chosen', async () => {
    currentUser.value.settings = { timezone: 'UTC', clockFormat: '24h' }
    const wrapper = await mountAccountSettings()

    await wrapper.find('select#account-clock-format').setValue('auto')
    await clickButton(wrapper, 'settings.account.profile.save')

    expect(settingsPatchBodies()).toEqual([{ settings: { clockFormat: null } }])
  })

  it('saves the timezone and the clock in one request', async () => {
    const wrapper = await mountAccountSettings()

    await wrapper.find('select#account-timezone').setValue('Europe/Berlin')
    await wrapper.find('select#account-clock-format').setValue('12h')
    await clickButton(wrapper, 'settings.account.profile.save')

    expect(settingsPatchBodies()).toEqual([{ settings: { timezone: 'Europe/Berlin', clockFormat: '12h' } }])
  })

  it('returns to the saved clock on discard', async () => {
    currentUser.value.settings = { timezone: 'UTC', clockFormat: '12h' }
    const wrapper = await mountAccountSettings()

    await wrapper.find('select#account-clock-format').setValue('24h')
    await clickButton(wrapper, 'settings.account.feedback.discard')

    expect(wrapper.find<HTMLSelectElement>('select#account-clock-format').element.value).toBe('12h')
    expect(settingsPatchBodies()).toEqual([])
  })
})
