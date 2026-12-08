import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { useCawpileSetting } from '../useCawpileSetting'

const state = vi.hoisted(() => ({
  user: null as { id: number; settings: { cawpileRatings?: boolean; showBookRequests?: boolean } } | null,
  api: vi.fn<() => Promise<{ ok: boolean }>>(),
}))

vi.mock('@/features/auth/composables/useAuth', () => ({ useAuth: () => ({ user: ref(state.user) }) }))
vi.mock('@/lib/api', () => ({ api: state.api }))

beforeEach(() => {
  vi.clearAllMocks()
  state.user = { id: 7, settings: { showBookRequests: false } }
  state.api.mockResolvedValue({ ok: true })
})

describe('useCawpileSetting', () => {
  it('is off when the account has never set it, including older server responses', () => {
    expect(useCawpileSetting().enabled.value).toBe(false)
  })

  it('saves only its own key and keeps the other settings on the current account', async () => {
    const setting = useCawpileSetting()

    expect(await setting.setEnabled(true)).toBe(true)
    expect(state.api).toHaveBeenCalledWith('/api/v1/users/me/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ settings: { cawpileRatings: true } }),
    })
    expect(setting.enabled.value).toBe(true)
  })

  it('does not write when the value is already set', async () => {
    state.user = { id: 7, settings: { cawpileRatings: true } }

    expect(await useCawpileSetting().setEnabled(true)).toBe(true)
    expect(state.api).not.toHaveBeenCalled()
  })

  it('leaves the setting unchanged when the save fails', async () => {
    state.api.mockResolvedValue({ ok: false })
    const setting = useCawpileSetting()

    expect(await setting.setEnabled(true)).toBe(false)
    expect(setting.enabled.value).toBe(false)
  })
})
